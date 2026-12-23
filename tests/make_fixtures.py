"""Regenerates fixtures.json from the Python reference implementation in pycore/.

    pip install numpy pillow pycryptodome
    python tests/make_fixtures.py
"""
import base64, hashlib, io, json, os, sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)

import numpy as np
from PIL import Image
from pycore import enigmatrix, image_engine, key_utils, text_engine

b64 = lambda b: base64.b64encode(b).decode()
sha = lambda b: hashlib.sha256(b).hexdigest()

KEYS = ["marigold", "SuperSecretKey99!", "a", "[12, 200, 7, 999, -3]", "چابی", "k" * 80, "\u0101\u0102b"]
TEXT = "The quick brown fox jumps over 13 lazy dogs! Caf\u00e9 \u00ff\n\ttabs @#$%^&*()"

fx = {"text": [], "image": [], "steg": [], "picit": [], "emx": [], "png": []}

for key in KEYS:
    for cipher in ["vigenere", "vigenere_plus", "scramble", "xor", "binary"]:
        out = text_engine.process_text(TEXT, key, "encrypt", cipher)
        fx["text"].append({"key": key, "cipher": cipher, "text": TEXT, "out": out})
urdu = "یہ ایک راز ہے"
for cipher in ["scramble", "xor"]:
    fx["text"].append({"key": "marigold", "cipher": cipher, "text": urdu,
                       "out": text_engine.process_text(urdu, "marigold", "encrypt", cipher)})

rng = np.random.RandomState(7)
yy, xx = np.mgrid[0:41, 0:67]
photo = np.stack([(xx * 3) % 256, (yy * 5) % 256, (xx + yy) * 2 % 256], -1).astype(np.uint8)
photo[10:20, 10:30] = rng.randint(0, 256, (10, 20, 3))


def png(img, **kw):
    buf = io.BytesIO()
    img.save(buf, format="PNG", **kw)
    return buf.getvalue()


raw = png(Image.fromarray(photo))
pixels = lambda b: b64(np.array(Image.open(io.BytesIO(b)).convert("RGB")).tobytes())
fx["photo"] = {"png": b64(raw), "rgb": b64(photo.tobytes()), "width": 67, "height": 41}

for key in KEYS:
    for mode in ["full", "legacy", "xor", "scramble"]:
        out = image_engine.encrypt_image_bytes(raw, key, mode=mode)
        fx["image"].append({"key": key, "mode": mode, "rgb": pixels(out)})

for cipher in ["vigenere", "vigenere_plus", "scramble", "xor", "binary"]:
    for locked in [True, False]:
        for _ in range(3):  # scan direction is random
            big = png(Image.fromarray(np.tile(photo, (3, 3, 1))))
            out = image_engine.hide_steg_data(big, "Meet at 9, caf\u00e9", "marigold", locked, cipher)
            fx["steg"].append({"cipher": cipher, "key": "marigold" if locked else None, "message": "Meet at 9, caf\u00e9", "png": b64(out)})
    for _ in range(3):
        out = image_engine.generate_picit_image("Meet at 9, caf\u00e9", "marigold", cipher)
        turned = png(Image.open(io.BytesIO(out)).rotate(90))
        fx["picit"].append({"key": "marigold", "message": "Meet at 9, caf\u00e9", "png": b64(out), "turned": b64(turned)})

priv, pub = key_utils.generate_rsa_keypair(2048)
fx["rsa"] = {"private": priv, "public": pub}
B = enigmatrix.BLOCK_SIZE
for key in ["marigold", "SuperSecretKey99!", "چابی", "abcd", "k" * 300]:
    for size in [5, B, B + 1234]:
        data = bytes((i * 31 + i // 256) % 256 for i in range(size))
        fx["emx"].append({"key": key, "size": size, "sha": sha(enigmatrix.encrypt_bytes(data, key))})
wrapped = enigmatrix.encrypt_bytes(b"\x05" * 100, "marigold", public_key_pem=pub)
fx["emxRsa"] = {"header": b64(wrapped[:-B]), "bodySha": sha(wrapped[-B:])}

# PNG variants the reader has to understand
base = Image.fromarray(photo)
variants = {"palette": base.quantize(200), "palette4bit": base.quantize(12), "gray": base.convert("L"),
            "bw": base.convert("1"), "rgba": base.convert("RGBA")}
for name, img in variants.items():
    data = png(img)
    fx["png"].append({"name": name, "png": b64(data), "rgb": pixels(data)})

with open(os.path.join(os.path.dirname(__file__), "fixtures.json"), "w") as f:
    json.dump(fx, f)
