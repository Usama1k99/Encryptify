# Encryptify

Encrypt files, hide messages in photos, turn text into images and scramble pictures, with a key you choose. Everything runs in the visitor's browser. There is no server and nothing is uploaded.

## How it's put together

| Path | What it is |
| --- | --- |
| `*.html`, `static/` | The whole site. Plain HTML, CSS and JavaScript modules with no build step: the one generated file is in the repository. |
| `static/js/engine/` | The ciphers. Work runs in a pool of web workers (`worker.js`, started by `engine-client.js`). A large file is split between several, a few megabytes at a time. |
| `wasm/` | The Rust engine from [Enigmatrix](https://github.com/Usama1k99/Enigmatrix), which does everything about `.emx` files: headers, passwords, RSA and blocks. `wasm/build.sh` turns it into `static/js/engine/enigmatrix-wasm.js`. |
| `static/js/ui/` | One script per page, plus shared form behaviour in `common.js`. |
| `sw.js` | Makes the site work offline. **List any new static file here** (a test checks this). |
| `pycore/` | The original Python version of the ciphers. Not deployed. It's the reference for the text and image tools, and for `.emx` files from before version 4. |
| `encsite/` | The older Django site. Not deployed. |

Files made with earlier versions still open.

### Moving to a newer Enigmatrix

1. Change the `tag` in `wasm/Cargo.toml`, run `cargo update` there and then `wasm/build.sh`.
2. Change the version in the page footers.
3. Install the Python module of the same version and run `python tests/make_engine_files.py`.

The tests fail if one of these is forgotten.

## Run it

```bash
python3 server.py
```

Then open http://localhost:3000. The dev server applies the headers from `vercel.json`, including the security policy.

## Test it

```bash
npm test
```

Needs Node 22 or later and nothing else. `tests/fixtures.json` holds output from the Python version, and `tests/engine-files.json` files from the desktop engine. To regenerate them, run `python tests/make_fixtures.py` and `python tests/make_engine_files.py`.

## Deploy it

Import the repository in Vercel and deploy. `vercel.json` has all the settings. The site is only static files, so it uses no serverless functions.
