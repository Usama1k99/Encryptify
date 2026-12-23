# Encryptify

Encrypt files, hide messages in photos, turn text into images and scramble pictures, with a key you choose. Everything runs in the visitor's browser. There is no server and nothing is uploaded.

## How it's put together

| Path | What it is |
| --- | --- |
| `*.html`, `static/` | The whole site. Plain HTML, CSS and JavaScript modules with no build step: the one generated file is in the repository. |
| `static/js/engine/` | The ciphers. Work runs in a pool of web workers (`worker.js`, started by `engine-client.js`). |
| `wasm/` | The Rust engine from [Enigmatrix](https://github.com/Usama1k99/Enigmatrix), which encrypts files about twice as fast. `wasm/build.sh` turns it into `static/js/engine/enigmatrix-wasm.js`. Browsers that can't run it use the JavaScript version. The version is the `tag` in `wasm/Cargo.toml`; the page footers show it too. |
| `static/js/ui/` | One script per page, plus shared form behaviour in `common.js`. |
| `sw.js` | Makes the site work offline. **List any new static file here** (a test checks this). |
| `pycore/` | The original Python version of the ciphers. Not deployed. It's the reference the JavaScript is tested against. |
| `encsite/` | The older Django site. Not deployed. |

Files made with earlier versions still open: the JavaScript engine writes the same bytes as `pycore`.

## Run it

```bash
python3 server.py
```

Then open http://localhost:3000. The dev server applies the headers from `vercel.json`, including the security policy.

## Test it

```bash
npm test
```

Needs Node 22 or later and nothing else. `tests/fixtures.json` holds output from the Python version. To regenerate it, run `python tests/make_fixtures.py`.

## Deploy it

Import the repository in Vercel and deploy. `vercel.json` has all the settings. The site is only static files, so it uses no serverless functions.
