"""用本地已授权的 Unity SDK 链接浏览器用的 Cubism 核心，无下载步骤。"""
import argparse
import hashlib
from pathlib import Path
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
OUTPUT = HERE.parents[1] / "src/renderer/src/performance/cubism/core.wasm"
ASSET = "Assets/Live2D/Cubism/Plugins/Experimental/Emscripten/latest/Live2DCubismCore.bc"
DIGEST = "48321caaae6f50fd72bb8d9d124a82baa75b3d5cdd3bca7e053cd324668b4e62"
EXPORTS = """
initLogging aligned_alloc
csmGetVersion csmHasMocConsistency csmReviveMocInPlace csmGetSizeofModel
csmInitializeModelInPlace csmReadCanvasInfo csmUpdateModel csmResetDrawableDynamicFlags
csmGetParameterCount csmGetParameterIds csmGetParameterValues csmGetParameterDefaultValues
csmGetParameterMaximumValues csmGetParameterMinimumValues csmGetPartCount
csmGetPartIds csmGetPartOpacities csmGetDrawableCount csmGetDrawableIds
csmGetDrawableConstantFlags csmGetDrawableDynamicFlags csmGetDrawableDrawOrders
csmGetDrawableRenderOrders csmGetDrawableOpacities csmGetDrawableTextureIndices
csmGetDrawableIndexCounts csmGetDrawableIndices csmGetDrawableMaskCounts
csmGetDrawableMasks csmGetDrawableVertexCounts csmGetDrawableVertexPositions
csmGetDrawableVertexUvs csmGetDrawableMultiplyColors csmGetDrawableScreenColors
""".split()


def core_archive(package: Path) -> bytes:
    with tarfile.open(package, "r:gz") as bundle:
        files = {m.name: m for m in bundle.getmembers() if m.isfile()}
        for name, entry in files.items():
            if not name.endswith("/pathname"):
                continue
            if bundle.extractfile(entry).read().strip() == ASSET.encode():
                data = bundle.extractfile(files[name[:-8] + "asset"]).read()
                if hashlib.sha256(data).hexdigest() == DIGEST:
                    return data
                break
    raise ValueError("缺少指定版本的 Core 或校验失败，请使用 Cubism SDK for Unity 5-r.4.2")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("unitypackage", type=Path)
    parser.add_argument("sysroot", type=Path)
    parser.add_argument("builtins", type=Path)
    parser.add_argument("--linker", default="wasm-ld")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        archive = work / "core.a"
        archive.write_bytes(core_archive(args.unitypackage))
        bridge = work / "bridge.o"
        subprocess.run([
            "clang", "--target=wasm32-wasip1", f"--sysroot={args.sysroot}",
            "-O3", "-c", HERE / "bridge.c", "-o", bridge,
        ], check=True)
        linker = [args.linker]
        if Path(args.linker).stem == "rust-lld":
            linker.extend(["-flavor", "wasm"])
        subprocess.run([
            *linker, "--no-entry", "--export-memory", "-O3", "--strip-all",
            *("--export=" + symbol for symbol in EXPORTS),
            archive, bridge, args.sysroot / "lib/wasm32-wasip1/libc.a",
            args.builtins, "-o", work / "core.wasm",
        ], check=True)
        OUTPUT.write_bytes((work / "core.wasm").read_bytes())
        print(OUTPUT, OUTPUT.stat().st_size)


if __name__ == "__main__":
    main()
