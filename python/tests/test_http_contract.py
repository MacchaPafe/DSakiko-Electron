"""验证正式 Node 接线使用的语音报文与可信资源边界。"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from typing import Dict

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from speech.server import request_from_json
from speech.worker import inference_device
from speech.scheduler import RequestError


class HttpContractTests(unittest.TestCase):
    """无需加载推理模型即可验证受理前的材料检查。"""

    def test_device_selection_for_mixed_models(self) -> None:
        """一份自动模式启动配置可先后加载 V5 和传统权重，MPS 离线时回退。"""
        self.assertEqual(inference_device("auto", "v5turbo", True), "mps")
        self.assertEqual(inference_device("auto", "v5turbo", False), "cpu")
        for version in ("v1", "v2", "v2Pro", "v2ProPlus", "v4"):
            self.assertEqual(inference_device("auto", version, True), "cpu")
        for device in ("cpu", "mps", "cuda"):
            for version in ("v2ProPlus", "v5turbo"):
                self.assertEqual(inference_device(device, version, True), device)

    def test_managed_assets_and_sampling(self) -> None:
        """允许宿主明确授权的数据目录，并固定采样参数。"""
        with tempfile.TemporaryDirectory() as directory:
            parent = Path(directory)
            root = parent / "resource"
            assets = parent / "assets"
            root.mkdir()
            assets.mkdir()
            resource = assets / "reference.wav"
            resource.write_bytes(b"audio")
            body: Dict[str, object] = {
                "text": "你好", "language": "zh", "priority": 1,
                "voice": {"gpt_weights_path": str(resource), "sovits_weights_path": str(resource),
                          "reference_audio_path": str(resource), "reference_text": "你好", "reference_language": "zh"},
                "sampling": {"top_k": 15, "top_p": 0.8, "temperature": 0.9, "seed": -1, "sample_steps": 16},
            }
            request = request_from_json(body, assets)
            self.assertEqual(request.speed, 0.88)
            self.assertEqual(request.sentence_pause_ms, 500)
            self.assertIsNotNone(request.sampling)
            assert request.sampling is not None
            self.assertEqual(request.sampling.top_p, 0.8)
            with self.assertRaises(RequestError):
                request_from_json(body, root)
            body["sampling"] = {"top_k": True, "top_p": 1, "temperature": 1, "seed": -1, "sample_steps": 16}
            with self.assertRaises(RequestError):
                request_from_json(body, assets)

    def test_speed_for_loaded_model(self) -> None:
        """一份任务可以匹配实际加载的不同权重，旧接口仍支持单一语速。"""
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            asset = root / "file"
            asset.touch()
            body: Dict[str, object] = {
                "text": "おはよう", "language": "ja", "priority": 1, "speed": 0.85,
                "voice": {"gpt_weights_path": str(asset), "sovits_weights_path": str(asset),
                          "reference_audio_path": str(asset), "reference_text": "はい", "reference_language": "ja"},
            }
            self.assertEqual(request_from_json(body, root).speed_for("v5turbo"), 0.85)
            request = request_from_json({**body, "v5_speed": 1.05}, root)
            for version in ("v2ProPlus", "v4", "v2"):
                self.assertEqual(request.speed_for(version), 0.85)
            self.assertEqual(request.speed_for("v5turbo"), 1.05)
            for value in (True, -1, 0, None, "1", float("inf"), float("nan")):
                with self.subTest(value=value), self.assertRaises(RequestError):
                    request_from_json({**body, "v5_speed": value}, root)

    def test_symlink_cannot_escape_authorized_root(self) -> None:
        """解析符号链接后仍必须处于受控目录。"""
        with tempfile.TemporaryDirectory() as directory:
            parent = Path(directory)
            root = parent / "resource"
            root.mkdir()
            outside = parent / "private.wav"
            outside.write_bytes(b"private")
            link = root / "link.wav"
            link.symlink_to(outside)
            body: Dict[str, object] = {"text": "test", "language": "en", "priority": 0,
                "voice": {"gpt_weights_path": str(link), "sovits_weights_path": str(link),
                          "reference_audio_path": str(link), "reference_text": "test", "reference_language": "en"}}
            with self.assertRaises(RequestError):
                request_from_json(body, root)
