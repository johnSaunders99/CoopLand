# 島嶼視圖美術：來源與授權

這個資料夾的角色和島嶼是 2D 像素畫，依 [chen-006/meow-ai-arena](https://github.com/chen-006/meow-ai-arena)（commit `ca1158c812a69a0cc3e4c8dc2a53366a5fdf30ad`）的體素角色和浮空島地圖重新繪製，屬於 MIT 授權素材的衍生作品。

原倉庫要求的署名（照原文）：

> 角色形象设计参考：小叶子XIYZ（B 站）；美术和制作：喵了个猫了个咪了个猫
>
> Character design reference: 小叶子XIYZ (Bilibili); art and production: 喵了个猫了个咪了个猫.

- 圖像由 OpenAI 圖像模型依上述參考圖繪製，再用 `tools/art-pixel.py` 縮成像素圖。
- App 圖示（`build/icon.png`、`icon.ico`、`icon.icns`）由 `scripts/app-icon.mjs` 用這個資料夾的碼頭島、Fable 和 Astra 組成，出處和授權同上。
- 角色不使用任何公司的商標圖形。角色名稱只用來對應模型，模型名和公司名屬於各自的權利人。
- 「關於」頁要顯示上面的署名、原倉庫連結和下面的 MIT 條文。

## MIT License（meow-ai-arena）

```
MIT License

Copyright (c) 2026 meow-ai-arena contributors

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
