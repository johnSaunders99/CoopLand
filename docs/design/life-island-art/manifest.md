# 生活大島｜第一階段美術審稿

**先看右下格：不讀檔名，能分出三種店面嗎？** 左邊是既有舊城、碼頭和共用客廳，右上是新島西南角，右下是新建築與既有道具、角色。全圖用同一個像素倍率，沒有把小件放大湊寬。

![新舊素材等倍並排](compare-1x.png)

[開啟 1× 原圖](compare-1x.png) · [看 2× 輪廓、屋瓦和木紋](compare-2x.png) · [看白底、深藍底與草地底](matte.png)

## 站上去看

![分欄 1× 試排，四個站位用相同角色作比例尺](preview.png)

這是 **576 × 360 的靜態合成**。同一張站姿重複四次，讓茶屋門前、小舖右側、郵局前方、棧橋轉角可以直接比較。信封特意放在郵亭偏右的位置：左端站人，仍看得出是郵局。北排兩側和東面留給後續設施，不是漏畫。

| 審稿重點 | 建議 |
|---|---|
| **先決定：底圖輪廓** | 這版接近長方形，石板比舊城規整，島底比舊城淺。建議保留目前的空地與路寬；如果覺得不像浮島，優先討論兩側岩緣，而不是往空地塞樹木或家具。 |
| **再看：三個入口** | 茶杯、信封和條紋棚在 1× 都有不同輪廓。小舖採向右折的櫃台；郵局是低矮窗口，不是第二間完整房屋。請看這兩種尺度和茶屋放在一起是否合意。 |
| **整合前：點擊優先權** | 人物與建築相疊時，建議先選到人，信箱待辦保留獨立入口。右下轉角兩個節點不能直接當成兩個可同時停留的席位。 |

## 四張獨立透明稿

來源：[繪製規格 §8](../life-island.md#八素材繪製規格)。**只供審稿，尚未放入產品。** 表中座標為美術像素，原點在畫布左上角；貼圖時保留整張透明邊距。

| 素材 PNG | 成品 | 貼圖左上角 | 可見色／透明像素 | 生成次數／採用稿 | 保留空間 |
|---|---:|---:|---:|---|---|
| [大島底圖](island-base.png) | 576×360 | (0,0) | 25／29,066 | 3／B3 | 首 24 列全透明，棧橋在底圖 |
| [F1 海風茶屋](bldg-cafe.png) | 144×96 | (216,24) | 26／5,642 | 1／C1 | 門檻下緣 (72,84)，底 12 px 全透明 |
| [F4 郵局](bldg-post.png) | 144×72 | (24,288) | 25／6,526 | 1／P1 | 右、下各 24 px 全透明；郵亭和信箱之間 x=99、100 兩欄全空 |
| [F2 雜貨小舖](bldg-shop.png) | 120×96 | (24,168) | 31／4,590 | 2／S2 | 右 12 px 全透明，(108,80) 向東接 W4 |

以上四張皆為單格 sRGB PNG，只含 Alpha 0、255。其他 PNG 為審稿合成，沒有把角色、道具、格線或待辦畫進這四張素材。

### 地圖與站位

[開啟 2× 格線、八塊預留地與棧橋路線](grid-2x.png) · [開啟 2× 人物點擊框](hits-2x.png)

![28 人靜態試排，郵筒上方的 3 是示意待辦](crowd.png)

- **格線圖**：細格是 24×24，米白框是八塊用地，黃點是 11 個腳底位置。青線從 W0 (48,336) 經 (166,336)、(166,276)、(192,276) 到 W7 (192,260)。包含兩端共 221 個整數點，腳底未接觸透明區、建築或島邊岩線。這是試走折線，不是已實作路網。
- **紅色短線**：從島外緣追蹤連續的岩色與深線，西側進入 F2 最多 5 px、東側進入 F7 最多 6 px。小舖實際從全圖 x=33 開始，沒有蓋到西緣；未來公會建議右邊留 8 px。顏色只能協助找邊界，不是碰撞圖。W4 正好在石板邊線，和岩壁共用深色。
- **紅框**：W9 (384,268)、W10 (408,248) 若都站人，42×46 點擊框重疊 18×26。這張 28 人示例保留 W10、沒有同時占用 W9；人物框彼此不疊，也不壓到茶桌、陽傘或長椅。W0、W2、W4 三處點擊框各與一棟建築的可見像素相交。角色尺寸不縮小，沿用各自錨點，部分造型重複。
- **郵筒上方的 3** 是仿現有室內信件樣式的靜態示意，不是使用者資料。29×13 示意區放在 (111,275)，避開這 28 個點擊框與試走折線上的 48×48 人物格。1× 時數字清楚，淺色信封和石板的對比較弱。未驗證實際收件匣、移動、點擊、不同縮放或效能；這張圖不能當成 28 人容量保證。

## 生圖來源與後製

- **來源**：本次單一對話內建 OpenAI 生圖工具 `image_gen.imagegen`，`transparent_background: true`。**模型：`gpt-image`**（七張原始 PNG 的 C2PA `softwareAgent` 均記為 `ChatGPT`／`gpt-image`；未提供更細的型號或版號）。共 7 次生成，包含 3 次重畫；工具未回報逐次費用。沒有用第二個對話、其他模型或替代繪圖器。
- **授權與署名**：新圖為本次生成的原創場景與建築，未指定第三方品牌、角色或既有作品，目視未見商標、文字或可辨識的既有角色。沒有把既有貼圖拼進四張原稿。審稿圖中的舊城、碼頭、客廳、角色與道具沿用專案素材，原出處、署名及 MIT 全文見 [CREDITS.md](../../../src/renderer/assets/island/CREDITS.md)，散布含這些素材的比較圖時須一併保留。既有素材的授權不代表新圖已另行授權。
- **輸出方法**：工具回傳的是大圖，且有半透明值，並非可直接使用的像素檔。以單一比例最近鄰取樣、對齊留白、硬化 Alpha、量化色票並讓外緣落在深線色；無分軸拉伸或拼接。B3 的草地內部有低透明度，按外輪廓連通性區分背景，把封閉低透明區映射回不透明草色。使用 §8.2 的共用色票，補色取自既有圖，包含小舖玻璃罐的青綠色。
- **可重現性**：下表是每張的原圖尺寸、等比倍率及成品座標偏移 (dx,dy)。輸出像素 (x,y) 取原圖 `floor((x + 0.5 − dx) / 倍率)`、`floor((y + 0.5 − dy) / 倍率)`；Alpha 門檻 128。原始大圖不是剛好整數倍，這裡列出實際對齊方式，沒有把提示詞裡的倍率當成交付結果。

| 稿 | 生成畫布 | 倍率 | 偏移 | 決定 |
|---|---:|---:|---|---|
| B1、B2 | 各 1586×992 | — | — | B1 北緣侵入留白、南路偏北；B2 石板有改善，南路仍離棧橋一段草地 |
| B3 | 1586×992 | 0.36 | (2.5,2.5) | 依格位圖重畫，保留連到棧橋的路口 |
| C1 | 1536×1024 | 0.089 | (3.8,−0.6) | 杯牌在人物頭上方 |
| P1 | 1774×887 | 0.082 | (1,−1.5) | 信封偏右，郵筒獨立 |
| S1 | 1402×1122 | — | — | 前柱擋右側，主要像是正面販售 |
| S2 | 1402×1122 | 1/12 | (4.65,5.5) | 移除前柱，櫃台向右延伸 |

## 實際提示詞

每次以「共用段落＋換行＋該稿段落」送出。B2、B3 使用的色塊圖只是 §2.2 的定位參考，不是輸出地形。可依下列順序重建：在 576×360 透明畫布，依次放矩形（x,y,w,h），最後等比放大 3 倍。原始畫面與模型回應不保證可逐像素重現。

- 草地 `#A4C648`：(24,24,528,288)、(12,48,552,240)、(402,288,132,72)。
- 石板 `#F4E3C8`：(72,120,456,48)、(144,168,48,72)、(384,168,48,72)、(144,240,288,48)、(72,264,72,24)、(432,264,96,24)。
- 棧橋 `#C47D44`：(20,288,152,72)，讓模型在預留地兩側各留 4 px 可畫邊緣。

<details>
<summary>共用段落</summary>

```text
Original hand-pixelled 2D game world sprite, part of one coordinated set, orthographic 55° overhead view from the south with some front face visible. Axis-aligned RPG tile map, horizontal and vertical axes, NEVER rotated to a diamond. Charming chunky pixel clusters with fine details, single dark 1-art-pixel stepped outline, 3 flat shades per material, brightest top, mid left, dark right, sun upper left. A standing person would be 44 art pixels tall but do not draw one. Limited 32-color palette, use these swatches: rock and ink #7C717F #444360 #151C30, meadow #A4C648 #6F9D47 #336B41, sandstone #F4E3C8 #D8C2AF #8B7D85, honey wood #F9CB8C #C47D44 #814730, fired tiles #D96548 #9B483C #733438, canvas #F9E5CC #D37151 #86473D, glass #92E9F5 #20D5FA #0B74BC, accents #F8F3E1 #EED959 #BD362F. Single isolated PNG with true alpha transparency outside; opaque inside. No text, digits, logos, identifiable IP, characters, grid lines, sky, clouds, sparkles, UI, flags, dots for notifications, smoke, shadows on the transparent background, checkerboard, gradients, blur, smoothing, antialiasing or 3D render.
```

</details>

<details>
<summary>B1｜底圖初稿</summary>

```text
Only the LARGE EMPTY FLOATING MEADOW TERRAIN. Landscape 8:5 PNG, 576 × 360 art pixels shown at exact 3x (1728 × 1080). The island occupies practically the WHOLE canvas. It is a broad, nearly rectangular level grassy plateau with irregular stepped rocky edges, not circular. Leave just 24 art px clear at top, extremely narrow margins left and right. The entire top is walkable down to 87% of the image; the underside is shallow. Along the center bottom only, a compact inverted mountain of chunky lavender-gray basalt columns tapering to the lower edge. Critically, there are TWO LARGE PROTRUDING FLAT EXTENSIONS at the very bottom, both flush to the bottom of frame: a rectangular uninterrupted honey-brown wooden plank landing at LOWER LEFT (x=24–168 y=288–360), and a rectangular extension of green GRASS at LOWER RIGHT (x=408–528 y=288–360). Deck attached directly to grass, no posts or railings.
Path layout is a very wide HORIZONTAL LADDER with only two rungs. Two parallel long straight cream and light beige stone highways of irregular warm sandstone slabs extend horizontally most of the width, each with BOTH ends sticking out past the vertical connections. Top road x=72–528 y=120–168. Lower road x=144–432 y=240–288 plus short half-width stubs x=72–144 and x=432–528 at y=264–288. Join them with just TWO short vertical stone paths x=144–192 and x=384–432. They enclose one broad rectangular empty lawn x=192–384 y=168–240. No paths leading north or down from this ring. Keep large level plain lime-green plots beyond both ends and the full width of the upper third completely open for placing buildings later. Little tufts of grass, tiny rocks ONLY on perimeter, subtle cluster texture, mostly quiet bright grass. Absolutely no buildings, trees, fountains, fences, walls, furniture, holes, water, bushes in middle, or plot markers.
```

</details>

<details>
<summary>B2｜底圖第二稿；輸入依序為色塊圖、B1</summary>

```text
Redraw one 8:5 floating island terrain sprite. Edit the FIRST input (flat color blocking diagram) by adding the beautiful detailed pixel art materials and shallow purple basalt cliff edge seen on the SECOND input (previous terrain draft). FOLLOW THE FIRST IMAGE GEOMETRY EXACTLY. Do not change the first image positioning, scale, margins, or placement of the colors. Keep the VERY STRAIGHT back edge of grass with a top empty band 1/15th of canvas height. Green = open sunlit spring grass with just a few tiny blade clusters near the perimeter. The green projection at bottom right is also grass right to the bottom edge. Cream = broad paved walkways of small cut rectangular warm limestone blocks with staggered joints, worn corners and fine seams. These two roads need to be as WIDE as in the color diagram and the ends of the bottom road are half-width. Brown = honey-gold wood planking right up to the stone path edge and flush against the very bottom of the picture. Add modest rocky lavender column cliff edges JUST OUTSIDE the green area on both sides, and a shallow inverted mountain of chunky violet rock pillars in the center bottom gap between the two projecting platforms. Little tufts and tiny stone details at outer edges only. Preserve generous quiet lawns. No buildings, people, trees, fences, posts, flower beds, objects, or water. True transparent background. Target 1728 × 1080 (576 × 360 at 3x).
```

</details>

<details>
<summary>B3｜底圖採用稿；只輸入色塊圖</summary>

```text
Texture this exact flat tile-map mask to create a polished pixel art game background sprite of an empty floating grass island. CRITICAL: trace the input boundaries precisely. Keep ALL the widths of the shapes and their positions pixel perfect. No reframing, no perspective. 8:5 canvas. The green region must remain a solid flat field of bright yellow-green grass including the rectangular jutting lawn at the very bottom right. Scatter very sparse tiny pixel blade clusters near edges; flat SOLID color in open spaces. The cream areas are warm sunlit, pale sandy flagstone paving. Each long road about 5 rows of small, staggered rectangular limestone blocks, softly weathered corners, warm fine pale taupe seams, a little chipped here and there. The brown area at bottom left is a solid horizontal honey wood plank pier deck, no posts. Both extensions (deck and lawn) extend all the way down to the BOTTOM edge. The narrow gap in the bottom center between them must show lovely chunky faceted columns of gray-violet basalt under the island, the rocks taper down into a compact upside-down mountain in this small gap. Add a thin fringe of blocky lavender cliff rocks outside the left and right borders, with a few tiny mossy stones at edges. Straight top border, keep top margin empty. Opaque grass, stone and wood throughout, no dark fog or shading on grass. No objects, no buildings, trees, furniture, fences, well, fountain, flowers, bushes, railings, water. One transparent 576x360 art pixel sprite at 3x resolution.
```

</details>

<details>
<summary>C1｜海風茶屋</summary>

```text
One beautiful tiny sea breeze TEAHOUSE building sprite for this island. Transparent 3:2 landscape composition, exactly 144x96 art pixels at 10x (1440x960); building itself has width to height ratio 1.55 to 1. Centered, occupies the upper 7/8 of the canvas, entire bottom 1/8 is clear. Front faces south (towards viewer and bottom), horizontal facade, almost symmetrical. Low WIDE hipped roof of warm burnt-orange terracotta tiles, broad sunny upper surface visible from above, highlighted ridge caps, burgundy underside, short square brick chimney near upper left. Charm of a little seaside timber-and-cream-plaster cottage. One defining and very legible emblem: an IVORY WHITE TEACUP shaped wooden sign with handle and saucer hangs prominently right in the center on the front eaves above the door. No other signage. Honey oak posts, two matching little glowing golden mullioned windows one on either side of the central oak door, a small wooden sill under each. A short narrow timber porch step, bottom center of doorstep at art position (72,84). Simplified chunky pixel clusters, dark chocolate and ink thin outlines. Keep front door looking large enough for a 44-pixel character. Pure isolated sprite: no ground, grass, path, garden, tables, chairs, plants, trees, smoke, written symbols, people, other structures or scene.
```

</details>

<details>
<summary>P1｜郵局</summary>

```text
Now the compact waterfront POST OFFICE kiosk from the same village. Match the tea house scale and look: burnt orange terracotta tiles with burgundy shaded edges, cream plaster, amber oak posts, dark warm outlines. Lower and smaller, wider than tall. ONE very wide sprite, aspect 2:1 PNG. Target 144x72 art pixels at 12x. Occupy only the upper left 120 x 48 area, leaving a transparent right sixth and bottom third. Total subject content 2.45 times as wide as it is high. Two separated silhouettes side-by-side aligned on the same baseline with a clear air gap between:
LEFT: a very squat broad wooden post counter BOOTH (not a house) with a low wide simple red terracotta tiled roof, horizontal ridge, seen clearly from above, front faces straight south toward viewer. Open shaded rectangular service hatch with wooden counter ledge. Its main focal point is a SINGLE large flat ivory sealed ENVELOPE relief with a crisp dark V-shaped fold on it, mounted on the front eaves slightly right of center. Big enough to read at thumbnail size. No chimney or cup.
RIGHT: one iconic freestanding vermilion red rounded pillar mailbox nearly 2/3 as tall as the booth, on a very short dark base, one distinct dark horizontal mail slot near the top, blank below the slot. Separate from booth by a small strip of full transparency. No text, stamps, letters flying, number, marks, symbol on the mailbox or flags. No platform, ground, boards underneath, fence, grass, shadow on floor, people, props, other buildings. True alpha transparent.
```

</details>

<details>
<summary>S1｜雜貨小舖初稿</summary>

```text
One general goods MARKET STALL for the same village. Single isolated 5:4 transparent sprite 120x96 art pixels at 12x. A little open wooden stall nearly square in silhouette. Camera above and slightly to its RIGHT so the RIGHT-HAND SIDE facing east is clearly OPEN to a customer. Keep verticals vertical. Biggest identifying shape: a gently draping canvas canopy in broad alternating warm ivory and terracotta-orange stripes with a soft scalloped hem, wide upper surface seen from above. Dark warm timber open shelving under it, a few simple jars of different colors (teal, amber), exactly two small wooden crates grouped LOW LEFT, a single little pot of bright new green leaves on the left. A small, completely EMPTY, horizontal light wooden signboard on the counter. Keep it clear, chunky and simple enough to read at 1x. Counter runs towards the RIGHT edge, ends near art x=108 y=80. Give the right side a clear open service bay, with no goods or objects blocking access. Composition: stall fits in x=8..107, y=4..91, leaving at least the last 12 pixels on the right completely clear. Absolutely no base tile, sidewalk, grass, flooring, shadows underneath, people, tile roofs, teacups, signs with writing, letters, price tags, money, gifts, mailboxes or other buildings. Same cozy dark outlines, amber timber and cream plaster palette as the tea house.
```

</details>

<details>
<summary>S2｜雜貨小舖採用稿；輸入 S1</summary>

```text
Edit this exact market stall sprite, keeping its lovely five-stripe cream and orange canvas, chunky timber frame, jars, pair of crates, little leafy plant and small blank wooden signboard. Change only the service opening and framing: it needs to serve a customer on the RIGHT, not in front. Remove the upright post blocking the customer on the front right. Open the whole right side, show the thick counter ledge projecting visibly out to the RIGHT of the canopy toward a customer standing just east of the lower-right corner of the stall. Make the wooden back wall and shadowed shelving visible inside the stall instead of the big transparent hole behind the counter. Show a bit more of the counter top and the stall's right side from above, a slightly lower and wider stall. Right edge of projecting counter at (108,80) on a 120x96 art pixel canvas, rest within x=8..107, y=5..92. Upper-right post stays well back. Leave 12 pixels of completely transparent background at right. NO ground or background. Front and right open. No person, lettering, money or signs with marks. Single transparent PNG, 5:4 aspect ratio, 120x96 at 12x.
```

</details>
