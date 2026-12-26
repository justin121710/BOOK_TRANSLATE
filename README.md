# 書籍翻譯器 BOOK_TRANSLATE

新安裝預選 **GPT-6.2 Sol 中等推理**。多頁預選 Batch，單頁使用即時預覽。GitHub Pages 僅提供 OpenAI 預覽，Claude 與 Gemini 可照常選用。詳見 [OpenAI 本機整合、測試及試驗限制](docs/openai-sol.md)。

首頁提供「翻譯並重製 PDF」與「加上文字層」兩種工具。翻譯會自動判斷來源語言，可選擇繁體中文、簡體中文、英文或日文作為目標；目標語言跟著書籍專案保存。英文譯文使用橫排。

首頁也可用「PDF 加上文字層」保留原 PDF 的圖表與原頁版面，加入可搜尋、
可複製的 OCR 原文。這條路只需 Google Cloud Vision 金鑰，直接輸出原語言 PDF。
若頁面已有足夠的原生文字，會直接沿用。其餘頁面由 Vision 自動辨識語言。
需要 OCR 的頁面會自動分批送出，每批最多 16 頁，並依影像大小縮減批次。Vision 仍按辨識的頁數計費。
原始 PDF、各批 OCR 結果和最近一次產出的 PDF 會暫存於同一瀏覽器。切換工具頁面後可回來查看進度。若瀏覽器在背景暫停或關閉工具，重新開啟後按「繼續處理」，已儲存的批次不必重送 Vision。成品可重新下載，也可移除以釋放空間。
超過 96 頁或 48 MiB 的 PDF 會按頁碼分冊，每冊最多 48 頁，也會依原檔平均每頁大小縮小冊數上限。每冊完成便可下載，重新開啟後可從未完成的分冊繼續。分冊保留頁面內容，原書目錄和跨冊連結無法沿用。
分冊全部完成後會自動合併為一份可搜尋的 PDF，分冊仍可個別下載。若合併中斷，或此前已完成分冊，可按「合併整本」，沿用原有分冊直接合併。
「上傳用 PDF」可調整每份檔案的大小上限，預設 30 MB（十進位）。工具會重壓可安全重新編碼的 JPEG 影像，沿用既有文字層。整本超過上限時會按實際檔案大小分冊。若單頁仍超標，會指出頁碼；未處理的原檔和既有成品可另行下載。
OCR 請求等待期間，工具會準備下一批頁面。實際速度仍取決於原檔、裝置和網路。

- 「排除浮水印文字」每行填一組完整字樣，允許空白、換行、大小寫及全半形差異，可比對任意位置。先看首個命中頁的原圖、排除字樣與保留文字，再下載或調整輸入。
- OCR 會自動暫時隱藏名稱含「浮水印」或 `Watermark` 等標記的圖層。已融入影像的浮水印可用字串比對排除，重疊到辨識不到的正文仍可能缺字。
- 輸出保留浮水印外觀。若指定字樣已存在於 PDF 文字層，命中的頁面會以原頁影像重建文字層，向量內容會轉為影像。
- PDF 能直接開啟但因加密無法改寫時，會自動以影像建立副本。所有頁面會轉為影像，有用的既有文字會重新加入，掃描正文則透過 OCR 加入。副本未加密，保留浮水印外觀，書籤、可點擊連結與可填寫表單不會帶入副本。需要開檔密碼的 PDF 仍無法在此工具讀取。

行動優先的 PWA，用 Safari 開啟後「分享 → 加到主畫面」就會變成 iPhone 上的 App。

- **[docs/workflow.md](docs/workflow.md)** — 使用流程、已知限制、尚未做的部分
- **[SPEC.md](SPEC.md)** — 完整規格、技術決策與已知衝突

---

## 開發

```bash
node tools/serve.mjs
```

開 <http://localhost:5173>。無建置步驟，直接 ES modules。

重新產生 PWA 圖示：

```bash
node tools/make-icons.mjs
```

### 開發時的快取陷阱

Service worker 與瀏覽器的模組快取都會讓你改了程式碼卻看到舊版。
`tools/serve.mjs` 已經送 `cache-control: no-store`，但模組圖仍可能被沿用。
改完看不到效果時，用帶 query 的網址重新載入，例如 `http://localhost:5173/?v=2`。

---

## 目前進度

| 里程碑 | 狀態 |
|---|---|
| M1 專案骨架、PWA 殼、金鑰管理、IndexedDB | ✅ 完成 |
| M2 輸入層（相機／相簿／PDF）＋ 透視校正 | ✅ 完成 |
| M3 Google Vision OCR、直排偵測、ruby 剔除 | ✅ 完成 |
| M4 Claude 翻譯、區塊分類、全書詞彙表 | ✅ 完成 |
| M5 直排排版引擎 | ✅ 完成（引擎與測試；接進 PDF 在 M6、接進預覽在 M7） |
| M6 圖片區偵測、PDF 輸出、字型子集化 | ✅ 完成 |
| M7 預覽比對、單塊重跑、匯出選項 | ✅ 完成 |
| M8 EPUB 獨立路徑 | ✅ 完成 |

所有里程碑完成。測試總表：`_scratch/runall.html`（8 份，使用模擬回應）。

M1 附帶已驗證的字型管線（`src/pdf/fonts.js`）：
16MB 可變 TTF → harfbuzz 子集化 → pdf-lib 嵌入，實測在瀏覽器內
子集化 253ms、產生 PDF 61ms，直排逐字定位與標點旋轉皆正常。

M2 的透視校正走 WebGL 逐像素反向 homography（`src/preprocess/warp.js`），
實測空白紙面接縫跳變率 0.00%、校正 20ms。PDF 匯入會自動偵測原生文字層，
有的話直接取用 glyph 級座標，完全跳過 OCR 也不產生 Vision 費用。

---

## 目錄

```
index.html                App 殼與 <template> 視圖
manifest.webmanifest      PWA manifest
sw.js                     service worker（殼快取；API 一律不快取）
css/app.css               全部樣式，色彩集中在 :root
src/
  main.js                 進入點、路由註冊、全域錯誤處理
  state/db.js             IndexedDB：頁面、文字塊、圖框、詞彙表、字型
  state/settings.js       金鑰與偏好（localStorage）
  ui/router.js            hash 路由
  ui/toast.js             浮動提示
  ui/dialog.js            自製對話框（不用 window.prompt/confirm）
  ui/cropper.js           四角校正編輯器（含放大鏡）
  ui/boxeditor.js         圖片框編輯器（新增、移動、調整、刪除）
  ocr/pagenum.js          頁碼判定（先於模型的確定性規則）
  ocr/mathspan.js         行內公式偵測與佔位符（公式不進模型）
  input/pages.js          頁面建立與衍生影像
  input/pdfin.js          PDF 匯入與原生文字層抽取
  input/epubin.js         EPUB 解析（章節、段落、剝除 ruby）
  input/epubpage.js       EPUB 分頁：統一書籍版式，翻譯後依中譯重排
  state/backup.js         整本書打包成 zip 備份與還原
  ocr/parse.js            Vision 回應 → 文字塊（純函式，可用固定樣本測）
  ocr/native.js           PDF 原生文字層 → 同一種文字塊形狀
  ocr/index.js            單頁與批次辨識、疊圖繪製
  translate/prompt.js     翻譯指令、結構化輸出 schema、費用估算
  translate/glossary.js   全書專有名詞對照表
  translate/index.js      單頁與批次翻譯、單塊重跑
  render/rules.js         直排字元規則：旋轉、標點位移、縦中横、禁則
  render/layout.js        排版計算，只算座標不畫圖（預覽與 PDF 共用）
  render/canvas.js        用 canvas 畫出排版結果，給預覽用
  preprocess/warp.js      透視校正（WebGL 為主、網格法備援）
  preprocess/enhance.js   縮放、去陰影、編碼
  api/vision.js           Google Cloud Vision
  api/claude.js           Anthropic Claude
  pdf/fonts.js            字型下載、快取、harfbuzz 子集化、缺字檢查
  pdf/figures.js          圖片區偵測（啟發式，需人工確認）與裁切
  pdf/export.js           產生成品 PDF
  views/                  home / project / page / review / glossary / settings
  version.js              版本號（和 sw.js 的 VERSION 要一起改）
tools/serve.mjs           開發伺服器
tools/make-icons.mjs      圖示產生器
_scratch/pdftest.html     瀏覽器端 PDF 產出驗證頁
_scratch/warptest.html    透視校正驗證頁（含接縫量測）
_scratch/ocrtest.html     OCR 解析的固定樣本測試（26 項，不花 API 額度）
_scratch/translatetest.html 翻譯流程測試（攔截 fetch 回傳預錄回應，不花 API 額度）
_scratch/layouttest.html  直排排版測試（含標點位置的放大視覺檢視）
_scratch/exporttest.html  端到端匯出測試：造假頁 → 偵測圖片 → 產生 PDF → 讀回驗證
_scratch/backuptest.html  備份還原來回一趟的驗證
_scratch/epubtest.html    EPUB 解析與分頁驗證
_scratch/runall.html      測試總表，一次跑完全部八份
```

---

## 使用前要準備

依功能選擇服務。OpenAI 預覽不需要金鑰。

1. **Google Cloud Vision** — OCR 與版面座標。
   取得與鎖定金鑰的完整步驟見 **[docs/google-vision-setup.md](docs/google-vision-setup.md)**。
2. **Anthropic Claude** — 翻譯與版面語意判讀。
   到 [Anthropic Console](https://console.anthropic.com/settings/keys) 建立金鑰。

3. **Gemini** — 可沿用有對應權限的 Google 金鑰。
4. **OpenAI** — 金鑰僅從本機服務環境載入，請勿放入瀏覽器或 Git。

Google、Gemini 及 Claude 的金鑰沿用瀏覽器 localStorage。
`tools/check-secrets.mjs` 會在每次 commit 前掃描，擋住手滑把金鑰寫進程式碼的情況
（已安裝為 `.git/hooks/pre-commit`）。

風險評估、配額上限與輪替方式見 **[docs/api-keys-safety.md](docs/api-keys-safety.md)**。

首次匯出 PDF 前要在設定頁下載中文字型，兩套合計約 17 MB（下載一次後快取）。

---

## 部署

推到 GitHub Pages 即可，沒有建置步驟。本機尚未安裝 `gh` CLI，
建立 repo 與首次推送需要手動處理。
