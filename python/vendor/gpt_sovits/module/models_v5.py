"""GPT-SoVITS 6d51ffce 的 Turbo 推理路径，复用现有 CFM 和 DiT。"""

from __future__ import annotations

from typing import TYPE_CHECKING

import torch

if TYPE_CHECKING:
    from module.models import SynthesizerTrnV3


@torch.inference_mode()
def synthesize_v5_mel(
    model: SynthesizerTrnV3,
    reference_features: torch.Tensor,
    target_features: torch.Tensor,
    reference_mel: torch.Tensor,
) -> torch.Tensor:
    """固定四步采样。长句保留参考音色，仅用前一段的末尾衔接下一段。"""
    alignment = min(reference_mel.size(-1), reference_features.size(-1))
    prompt = reference_mel[..., :alignment][..., -500:]
    features = reference_features[..., :alignment][..., -500:]
    frames = prompt.size(-1)
    chunk_size = min(1000 - frames, 640)
    results = []
    previous = features
    for target in target_features.split(chunk_size, dim=-1):
        mel, context = prompt, features
        if results:
            tail = min(32, frames, previous.size(-1), results[-1].size(-1))
            mel = torch.cat((prompt[..., :-tail], results[-1][..., -tail:]), dim=-1)
            context = torch.cat((features[..., :-tail], previous[..., -tail:]), dim=-1)
        mu = torch.cat((context, target), dim=-1).transpose(2, 1)
        lengths = torch.full((mu.size(0),), mu.size(1), dtype=torch.long, device=mu.device)
        generated = model.cfm.inference(mu, lengths, mel, 4, temperature=0.875, inference_cfg_rate=0)
        results.append(generated[..., frames:])
        previous = target
    return torch.cat(results, dim=-1)
