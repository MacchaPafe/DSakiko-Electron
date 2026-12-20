"""隔离推理进程内共享公共前端，按权重组合保留角色模型和参考缓存。"""

from __future__ import annotations

import asyncio
import gc
import multiprocessing
import os
import sys
import traceback
from multiprocessing.connection import Connection
from pathlib import Path
from typing import Dict, Optional, Tuple, Union, cast

from .contracts import DEFAULT_SPEECH_PAUSE_MS, SpeechRequest, ModelWeights
from .gpt_sovits_resources import GptSovitsResources, GptSovitsResourceSet, configure_text_resources
from .runtime import remove_runtime_path, temporary_audio_path


def prohibit_nltk_download(*args: object, **kwargs: object) -> bool:
    """离线推理不得隐式联网，缺少词典时交给资源模块重新准备。"""
    raise RuntimeError("缺少 NLTK 语言资源，请在附加资源页面重新准备语音合成资源")


def write_mp3(output: Path, samples: object, sample_rate: int) -> None:
    """直接编码新合成的单声道波形，文件写完后再交给资源库。"""
    import soundfile

    # 当前支持的 GSV 架构输出 32 或 48 kHz。libsndfile 的 MPEG-1 恒定码率
    # 按 320 到 32 kbps 线性映射压缩级别，低采样率的 MPEG-2 使用另一套范围。
    if sample_rate not in (32000, 44100, 48000):
        raise ValueError(f"不支持的语音合成采样率：{sample_rate}")
    temporary = temporary_audio_path(output)
    soundfile.write(
        temporary, samples, sample_rate, format="MP3", bitrate_mode="CONSTANT",
        compression_level=(320 - 64) / (320 - 32),
    )
    os.replace(temporary, output)


def inference_device(preference: str, version: str, mps_available: bool) -> str:
    """共享进程可驻留不同架构，自动模式按本次实际加载的权重选择设备。"""
    if preference != "auto":
        return preference
    if version == "v5turbo" and mps_available:
        return "mps"
    return "cpu"


def worker_main(pipe: Connection, resources: Union[GptSovitsResources, GptSovitsResourceSet], device: str, directory: str, precision: str = "float32", architecture: str = "v2", font_cache: Optional[Path] = None) -> None:
    """在隔离进程加载复制的推理代码，仅从外部位置读取权重。"""
    try:
        if precision == "float16" and device != "cuda":
            raise ValueError("仅 CUDA 语音运行环境支持 FP16。")
        vendor = Path(__file__).resolve().parents[1] / "vendor" / "gpt_sovits"
        runtime = Path(directory)
        runtime.mkdir(parents=True, exist_ok=True)
        os.chdir(runtime)
        sys.path.insert(0, str(vendor))
        os.environ["MPLCONFIGDIR"] = str(font_cache or runtime / "matplotlib")
        os.environ["XDG_CACHE_HOME"] = str(runtime / "cache")
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["DSAKIKO_TEXT_CACHE_DIR"] = str(runtime)
        os.environ["TOKENIZERS_PARALLELISM"] = "false"
        import torch
        import pyopenjtalk
        import nltk
        nltk.download = prohibit_nltk_download
        nltk_directory = os.environ.get("NLTK_DATA")
        if nltk_directory:
            nltk.data.path[:] = [nltk_directory]
        dictionary = os.environ.get("OPEN_JTALK_DICT_DIR")
        if dictionary:
            pyopenjtalk.OPEN_JTALK_DICT_DIR = os.fsencode(dictionary)
        if not Path(os.fsdecode(pyopenjtalk.OPEN_JTALK_DICT_DIR)).is_dir():
            raise RuntimeError("Python 环境缺少 Open JTalk 字典，请先准备日语词典再启动语音")
        from process_ckpt import get_sovits_version_from_path_fast

        torch.set_num_threads(2)
        if device == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("配置了 CUDA，但设备不可用")
        mps_available = device in ("auto", "mps") and torch.backends.mps.is_available()
        if device == "mps" and not mps_available:
            raise RuntimeError("配置了 MPS，但设备不可用")
        configure_text_resources(next(iter(resources.versions.values())) if isinstance(resources, GptSovitsResourceSet) else resources)
        from TTS_infer_pack.TTS import TTS, TTS_Config, SharedFrontendModels
        pipelines: Dict[Tuple[str, str], TTS] = {}
        frontends: Dict[str, SharedFrontendModels] = {}

        def load_model(profile: ModelWeights) -> TTS:
            """加载角色独立权重，进程内的公共语言与音频前端只创建一次。"""
            key = (profile.gpt_weights_path, profile.sovits_weights_path)
            if key in pipelines:
                return pipelines[key]
            version = get_sovits_version_from_path_fast(profile.sovits_weights_path)[1]
            if isinstance(resources, GptSovitsResourceSet):
                selected = resources.select(version)
            else:
                if version != architecture:
                    raise RuntimeError("权重结构与固定启动配置不一致")
                selected = resources
            selected_device = inference_device(device, version, mps_available)
            print(f"Voice inference: {version} / {selected_device} / {precision}", flush=True)
            config = TTS_Config({
                "device": selected_device,
                "is_half": precision == "float16", "version": version,
                "t2s_weights_path": profile.gpt_weights_path,
                "vits_weights_path": profile.sovits_weights_path,
            }, selected)
            frontend_device = str(config.device)
            if frontend_device not in frontends:
                frontends[frontend_device] = TTS.create_frontend_models(
                    selected.bert, selected.hubert, frontend_device, config.is_half
                )
            pipelines[key] = TTS(config, frontend_models=frontends[frontend_device])
            print(f"Loaded voice model: {Path(profile.sovits_weights_path).name}", flush=True)
            return pipelines[key]

        def render(request: SpeechRequest, output: str) -> float:
            """用当前角色的专属参考缓存生成完整文件。"""
            pipeline = load_model(request.voice)
            inputs: Dict[str, object] = {
                "text": request.text, "text_lang": request.language,
                "ref_audio_path": request.voice.reference_audio_path,
                "prompt_text": request.voice.reference_text, "prompt_lang": request.voice.reference_language,
                "text_split_method": "cut0", "speed_factor": request.speed_for(pipeline.configs.version),
                "fragment_interval": (request.sentence_pause_ms if request.sentence_pause_ms is not None else DEFAULT_SPEECH_PAUSE_MS) / 1000,
                "top_k": 15, "top_p": 1.0, "temperature": 1.0, "seed": -1,
                "parallel_infer": False, "use_cuda_graph": False, "sample_steps": 16,
            }
            if request.sampling is not None:
                inputs.update({"top_k": request.sampling.top_k, "top_p": request.sampling.top_p,
                               "temperature": request.sampling.temperature, "seed": request.sampling.seed,
                               "sample_steps": request.sampling.sample_steps})
            generator = pipeline.run(inputs)
            try:
                sample_rate, samples = next(generator)
                write_mp3(Path(output), samples, sample_rate)
                return len(samples) * 1000 / sample_rate
            finally:
                generator.close()

        while True:
            item = pipe.recv()
            if item is None:
                break
            action, profile, request, output = item
            try:
                if action == "drop":
                    pipelines.pop((profile.gpt_weights_path, profile.sovits_weights_path), None)
                    gc.collect()
                    if device == "cuda":
                        torch.cuda.empty_cache()
                    elif mps_available:
                        torch.mps.empty_cache()
                    duration = 0.0
                elif action == "prepare":
                    load_model(profile)
                    duration = 0.0
                else:
                    duration = render(request, output)
                pipe.send({"duration_ms": duration})
            except Exception as exc:
                traceback.print_exc()
                message = str(exc).lower()
                exhausted = isinstance(exc, MemoryError) or "out of memory" in message or "can\x27t allocate memory" in message
                pipe.send({"error": "memory" if exhausted else "failed"})
    except (EOFError, BrokenPipeError):
        pass
    except Exception:
        traceback.print_exc()
        try:
            pipe.send({"error": "推理进程失败"})
        except (OSError, BrokenPipeError):
            pass
    finally:
        pipe.close()


class ResidentVoice:
    """同一推理进程中由调度器独立淘汰的角色。"""

    def __init__(self, process: ProcessWorker, voice: ModelWeights) -> None:
        """绑定角色和实际持有权重的进程。"""
        self.process = process
        self.voice = voice

    @property
    def available(self) -> bool:
        """进程退出时，其中所有角色权重均已失效。"""
        return not self.process.closing and self.process.process.is_alive()

    async def prepare(self) -> None:
        """已加载的权重命中进程内缓存。"""
        await self.process.command("prepare", self.voice)

    async def synthesize(self, request: SpeechRequest, output: Path) -> float:
        """按提交的参考条件朗读。"""
        return await self.process.synthesize(request, output)

    async def close(self) -> None:
        """仅卸载这套角色权重，其他角色和公共前端继续驻留。"""
        if self.available:
            try:
                await self.process.command("drop", self.voice)
                return
            except (OSError, EOFError, RuntimeError):
                # 管道失效或卸载失败后全部驻留记录失效，交给下一次调度重建。
                pass
        await self.process.close()


class ProcessWorker:
    """主进程通过轮询管道等待结果，加载模型期间控制接口仍可响应。"""

    def __init__(self, voice: Optional[ModelWeights], resources: Union[GptSovitsResources, GptSovitsResourceSet], device: str, directory: str, precision: str = "float32", architecture: str = "v2", font_cache: Optional[Path] = None) -> None:
        """启动一个受调度器控制的隔离推理进程。"""
        context = multiprocessing.get_context("spawn")
        self.pipe, child = context.Pipe()
        self.directory = Path(directory)
        created = False
        try:
            # 只删除本实例新建的独占目录，拒绝接管调用方已有的文件。
            self.directory.mkdir(parents=True, exist_ok=False)
            created = True
            self.process = context.Process(target=worker_main, args=(child, resources, device, directory, precision, architecture, font_cache), daemon=True)
            self.process.start()
        except BaseException:
            self.pipe.close()
            if created:
                remove_runtime_path(self.directory)
            raise
        finally:
            child.close()
        self.lock = asyncio.Lock()
        self.voice = voice
        self.closing = False
        self.close_task: Optional[asyncio.Task[None]] = None

    async def synthesize(self, request: SpeechRequest, output: Path) -> float:
        """等待完整结果；进程退出时结束等待。"""
        return await self.command("synthesize", request.voice, request, str(output))

    async def command(self, action: str, voice: ModelWeights, request: Optional[SpeechRequest] = None, output: str = "") -> float:
        """对同一推理管道串行收发，防止不同请求消费对方的结果。"""
        async with self.lock:
            self.pipe.send((action, voice, request, output))
            return await self.receive()

    async def prepare(self) -> None:
        """在真实台词到达前准备模型。"""
        if self.voice is None:
            raise RuntimeError("尚未指定要准备的语音模型")
        await self.command("prepare", self.voice)

    async def receive(self) -> float:
        """等到进程回复或退出。"""
        while not self.closing:
            if self.pipe.poll():
                result = cast(Dict[str, object], self.pipe.recv())
                duration = result.get("duration_ms")
                if isinstance(duration, (int, float)) and not isinstance(duration, bool):
                    return float(duration)
                if result.get("error") == "memory":
                    raise MemoryError("语音推理内存不足")
                raise RuntimeError("推理进程报告失败")
            if not self.process.is_alive():
                raise RuntimeError("推理进程意外退出")
            await asyncio.sleep(0.05)
        raise RuntimeError("推理进程已关闭")

    async def close(self) -> None:
        """所有关闭调用共享退出确认，取消等待者不会取消进程回收。"""
        if self.close_task is None:
            self.close_task = asyncio.create_task(self._close())
        await asyncio.shield(self.close_task)

    async def _close(self) -> None:
        """先终止再确认退出；升级为 kill 后仍等待真实结束，不把超时当成成功。"""
        self.closing = True
        if self.process.is_alive():
            self.process.terminate()
        await asyncio.to_thread(self.process.join, 5)
        if self.process.is_alive():
            self.process.kill()
            await asyncio.to_thread(self.process.join)
        if self.process.is_alive() or self.process.exitcode is None:
            raise RuntimeError("推理进程尚未确认退出")
        self.pipe.close()
        await asyncio.to_thread(remove_runtime_path, self.directory)
