"""Regenerates engine-files.json: small files made by the Enigmatrix engine for desktops.

    pip install <the .whl file from https://github.com/Usama1k99/Enigmatrix/releases>
    python tests/make_engine_files.py
"""
import base64, json, os, tempfile

import enigmatrix

KEY, TEXT = "marigold چابی", "Meet at 9, café"
b64 = lambda b: base64.b64encode(b).decode()
private, public = enigmatrix.generate_keypair(2048)

files = {
    "key": enigmatrix.encrypt_bytes(TEXT.encode(), KEY),
    "rsa": enigmatrix.encrypt_bytes(TEXT.encode(), public_pem=public),
}
# Only files can be empty
with tempfile.TemporaryDirectory() as folder:
    plain, encrypted = os.path.join(folder, "plain"), os.path.join(folder, "encrypted")
    open(plain, "wb").close()
    enigmatrix.encrypt_file(plain, encrypted, KEY)
    with open(encrypted, "rb") as f:
        files["empty"] = f.read()

out = {"version": enigmatrix.__version__, "key": KEY, "text": TEXT, "private": private, "public": public,
       "files": {name: b64(data) for name, data in files.items()}}
with open(os.path.join(os.path.dirname(__file__), "engine-files.json"), "w", encoding="utf-8", newline="\n") as f:
    json.dump(out, f, indent=1)
