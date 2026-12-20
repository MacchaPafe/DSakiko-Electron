"""不下载大模型即可验证 Turbo 的采样参数、跨片段参考和权重识别。"""
from __future__ import annotations

import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "vendor" / "gpt_sovits"))


@unittest.skipUnless(importlib.util.find_spec("torch"), "需要语音运行环境")
class TurboTests(unittest.TestCase):
    """复用生产的分段算法，替代模型仅记录张量。"""

    def test_chunks(self) -> None:
        """长参考最多留五百帧，后续每段仅替换末尾三十二帧。"""
        import torch
        from module.models_v5 import synthesize_v5_mel

        cfm = Mock()
        cfm.inference.side_effect = lambda mu, *_args, **_options: mu.transpose(1, 2)
        features = torch.arange(600).reshape(1, 1, -1)
        target = torch.arange(1000, 2017).reshape(1, 1, -1)
        generated = synthesize_v5_mel(SimpleNamespace(cfm=cfm), features, target, features + 1)
        torch.testing.assert_close(generated, target)
        self.assertEqual(cfm.inference.call_count, 3)
        for call, frames in zip(cfm.inference.call_args_list, (1000, 1000, 517)):
            self.assertEqual(call.args[1].item(), frames)
            self.assertEqual(call.args[3], 4)
            self.assertEqual(call.kwargs, {"temperature": 0.875, "inference_cfg_rate": 0})
        prompt = cfm.inference.call_args_list[1].args[2]
        torch.testing.assert_close(prompt[..., :-32], features[..., 100:568] + 1)
        torch.testing.assert_close(prompt[..., -32:], target[..., 468:500])

    def test_version(self) -> None:
        """不依赖路径和扩展名识别 LoRA 头与完整权重中的架构标志。"""
        from process_ckpt import get_sovits_version_from_path_fast
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "任意名称"
            for data, version, lora in ((b"08", "v5turbo", True), (b"04", "v4", True),
                                        (b"PKversion\x00v5turbo", "v5turbo", False)):
                path.write_bytes(data)
                self.assertEqual(get_sovits_version_from_path_fast(path), ["v2", version, lora])
