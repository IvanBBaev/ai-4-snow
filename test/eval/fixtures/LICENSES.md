# Sources and licences of the recordings

The `.jsonl` files are redacted and shortened copies of public recordings of `copilot -p … --output-format json`. The `.usage.json`
files are unchanged copies of public recordings of what `--usage-output-file` wrote, as their sources published them. They are test
data and are not in the npm package.

| File | Source | Copyright |
|---|---|---|
| `copilot-1.0.116.jsonl` | <https://github.com/marcusrbrown/opencode-copilot-delegate>, commit 2e4a552cc839529aec141c3f7df5f06823ee7801, `tests/fixtures/normal-run-1.0.116.jsonl` | Copyright (c) 2026 Marcus R. Brown |
| `copilot-1.0.121.jsonl` | <https://github.com/jpiaggio/agents-vs-playbooks-pilot>, commit 8eac18be9dc1064a3f6a7f787cfa1d3f1743f33a, `data/trials/copilot__S0__bugfix-abbreviate-middle__r3/out/transcript.jsonl` | Copyright (c) 2026 Juan Piaggio |
| `copilot-1.0.112-edit.usage.json` | <https://github.com/duskfleet/duskfleet>, commit 4691ae156c1a31d957e539f8a6681024ffb9d939, `packages/mcp/test/fixtures/copilot/edit.usage.json` | Copyright (c) 2026 DuskFleet contributors |
| `copilot-1.0.112-resume.usage.json` | The same repository and commit, `packages/mcp/test/fixtures/copilot/resume.usage.json`: the same session, resumed | Copyright (c) 2026 DuskFleet contributors |
| `copilot-1.0.116.usage.json` | <https://github.com/marcusrbrown/opencode-copilot-delegate>, commit ea6d0d881eccb87a32e8282a31e2f0088c51516e, `tests/fixtures/usage/normal.json` | Copyright (c) 2026 Marcus R. Brown |

Each is under the MIT License, with the copyright line above:

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
