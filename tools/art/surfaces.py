"""재질 그림(tools/art/src/*.webp) 12칸을 한 장(art/surfaces.webp, 4x3칸 512px)으로 굽는다.

게임은 이 그림을 '색'이 아니라 '결'로 쓴다: 칸마다 평균으로 나눠 두고, 정점 색에 곱한다.
저장 값 = sqrt(선형값/평균)/2 이므로 셰이더에서 t*t*4 로 되돌린다(src/surface.js).
칸 순서는 src/geometry.js 의 SURFACES 와 같아야 한다.
"""
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SIZE = 512
# 이름, 채도(1이면 그림의 색 차이를 그대로, 0이면 밝기만), 가장자리 섞는 폭
LAYERS = [
    ("plain", 0.0, 0), ("roof", 0.5, 20), ("tin", 0.7, 20), ("plaster", 0.7, 72), ("brick", 0.75, 8), ("pave", 0.6, 8),
    ("asphalt", 0.5, 90), ("grass", 0.6, 90), ("dirt", 0.5, 90), ("wood", 0.5, 8), ("concrete", 0.6, 72), ("leaves", 0.55, 90),
]


def lin(a):
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)


def plain():
    rng = np.random.default_rng(7)
    acc = np.zeros((SIZE, SIZE))
    for k, amp in ((4, 0.10), (12, 0.07), (48, 0.05), (160, 0.04)):
        im = Image.fromarray(rng.random((k, k)).astype(np.float32))
        big = np.asarray(Image.fromarray(np.tile(np.asarray(im), (3, 3))).resize((SIZE * 3, SIZE * 3), Image.BICUBIC))
        acc += (big[SIZE:2 * SIZE, SIZE:2 * SIZE] - 0.5) * amp * 2
    return np.repeat((1 + acc)[..., None], 3, 2)


def blur(a, sigma):
    """되풀이되는 그림이라 가장자리를 이어 붙인 가우스 흐림(FFT)."""
    f = np.fft.fftfreq(a.shape[0])
    g = np.exp(-2 * (np.pi * sigma) ** 2 * (f[:, None] ** 2 + f[None, :] ** 2))
    return np.real(np.fft.ifft2(np.fft.fft2(a) * g))


def seamless(a, w):
    """마주 보는 가장자리를 w픽셀 폭으로 섞어 이음매를 없앤다."""
    if not w:
        return a
    for ax in (0, 1):
        a = np.moveaxis(a, ax, 0).copy()
        n = a.shape[0]
        t = np.linspace(0.5, 0, w)[:, None, None]
        head, tail = a[:w].copy(), a[n - w:][::-1].copy()
        a[:w] = head * (1 - t) + tail * t
        a[n - w:] = (tail * (1 - t) + head * t)[::-1]
        a = np.moveaxis(a, 0, ax)
    return a


sheet = Image.new("RGB", (SIZE * 4, SIZE * 3))
for i, (name, sat, blend) in enumerate(LAYERS):
    if name == "plain":
        a = plain()
    else:
        im = Image.open(ROOT / f"tools/art/src/{name}.webp").convert("RGB").resize((SIZE, SIZE), Image.LANCZOS)
        a = seamless(lin(np.asarray(im, dtype=np.float64) / 255), blend)
        # 넓은 얼룩은 되풀이가 눈에 띄므로 낮은 주파수를 줄인다
        lum = a.mean(2)
        low = blur(lum, SIZE / 6)
        a = a * (lum.mean() / low)[..., None] ** 0.8
        a = a / a.mean((0, 1))
        g = a.mean(2, keepdims=True)
        a = g + (a - g) * sat
    out = np.clip(np.sqrt(np.clip(a, 0, 4)) / 2, 0, 1)
    sheet.paste(Image.fromarray((out * 255 + 0.5).astype(np.uint8)), ((i % 4) * SIZE, (i // 4) * SIZE))
dst = ROOT / "art/surfaces.webp"
sheet.save(dst, quality=88, method=6)
print(dst, dst.stat().st_size // 1024, "KB")
