# OpenAI Sol 翻譯與 Batch 試驗

本分支以 682da41 為基底。新安裝預選 Sol，已有 provider 的瀏覽器不改選項。舊書或舊設定沒有明存 provider 時沿用 Gemini。原書、術語、人工校訂留在原瀏覽器。localhost、127.0.0.1 與 GitHub Pages 的資料彼此獨立，請使用既有備份功能移轉書籍。

## 只在本機預覽

使用 Node 24，在專案根目錄執行 `node tools/serve.mjs`，開啟 [本機書櫃](http://127.0.0.1:5173/)。一般模式沒有 OpenAI 轉送能力。僅限這台電腦，勿轉發連接埠。既有 Google Vision、Gemini 和 Claude 按鈕仍可呼叫其服務。離線驗收請使用全新的瀏覽器設定檔，不要按測試金鑰、OCR 或其他供應商的實際翻譯。

1. 設定中選 OpenAI、翻譯模型與多頁模式。審查預設關閉，開啟只顯示獨立按鈕。
2. 在有文字的書籍中選「預覽翻譯費用」，或從「其他操作」選待翻譯頁碼範圍。單頁、單塊重跑走即時預覽。檢查目標語言、模型、筆數、預留與送出內容。可先按章整理詞彙，固定前 120 個常用詞。跨頁只借下一頁第一段，按原始 ID 回寫，保留前頁原文作參考。不要在未完成的跨頁句中切分章節。
3. 審查選擇已有譯文的一頁，模型預設為 Astra 高推理。審查與翻譯分別預覽、分別確認。審查建議只呈現證據與修改建議，需人工輸入完整譯文並確認寫入。一次性預算不可連續執行兩項工作。
4. 僅預覽時關閉即可。真正上傳需另行授權。瀏覽器不會記住配對碼，不傳原頁圖片。Batch 包含文字、座標、原文尾段、指示和術語。審查另外包含譯文。

## 離線回歸

從根目錄執行以下命令。PowerShell 先設定 `$env:BT_REPO='.'` 再執行第二行的 node 部分。

```sh
node --test src/openai/*.test.mjs
BT_REPO=. node --test src/openai/*.test.mjs tools/openai-service.test.mjs
node src/openai/bench.mjs mock .
node src/openai/bench.mjs batch .
node src/openai/bench.mjs compare .
node src/openai/bench.mjs jsonl .
node tools/check-secrets.mjs
```

使用 [瀏覽器測試總表](http://127.0.0.1:5173/_scratch/runall.html) 驗證。測試會操作 IndexedDB，請使用隔離設定檔。PDF 與 EPUB 測試需要靜態相依套件及字型，可預先快取。翻譯與辨識回應由測試模擬。原型的 pilot.mjs 僅保留授權與排他鎖函式，無獨立送出入口。

本次驗收採 Node 24.24、Chromium 143、Playwright，瀏覽器以攔截方式從本機供應專案檔與固定相依資源，停用 service worker 並阻擋其他網路。PDF 使用 pdf-lib 1.17.1、fontkit 1.1.1、PDF.js 4.6.82、HarfBuzz 0.4.7 及 Noto TC 可變字型。

|驗收|結果|
|---|---|
|獨立模擬|53 項通過|
|含實際 prompt、模擬 Claude 和本機服務|62 項通過，已含獨立項目|
|瀏覽器|OCR、排版、翻譯、OpenAI、PDF 匯出、可搜尋 PDF、備份、EPUB 共 8 套通過|
|393 × 852|新安裝、供應商切換、審查設定持久化、兩頁 Batch 費用預覽通過|

未進行實際模型推論、線上 Batch、真實帳務對帳、正式部署、實體 iOS 或 service worker 離線重載驗收。模擬品質檢查只驗證能抓出指定錯誤。公式、否定語意、OCR 與表格仍需人工校對。回歸另修復英文子集字型讀取越界、隱形文字的數字 7 被取代，以及 Gemini 測試缺少假金鑰。

## 日後本人明確授權後

僅供單機單人使用。確認 [Personal 贈額](https://platform.openai.com/settings/organization/billing/credit-grants)、組織、可用模型、最新單價及內容外送權限。通知的 44 美元不代表剩餘餘額。只在已授權的終端以環境注入 OPENAI_API_KEY，再使用 `node tools/serve.mjs --openai`。啟用本機配對本身不送出。使用 127.0.0.1，輸入終端產生的短期工作階段配對碼。核對終端顯示的專案、工作、模型、模式、費用、餘額，再由本人輸入指定確認內容。請勿委託代理代填或解除預算鎖。

- 試驗只放行一個工作。標準、Batch 和審查共用家目錄 .book-translate-20270105-v2.lock，先排他預留再發送。按目前設定，臺北時間 2027-01-05 零時前停用，Batch 提早 24 小時，其他工作提早 120 秒。單筆最多 4096 輸出，試驗預留以 UTF-8 請求位元組加 8192 估輸入，按預設快取寫入計價，超過 50000 估算輸入拒絕。US$0.32 限制為本機估算，不能跨機、約束其他程式或取代平台帳單。
- 多頁 Batch 以相同模型分檔，檢查 50000 筆、200 MB 和每檔估算 token 預算。BT_QUEUE_TOKENS 預設 50000。還需核對組織實際排隊餘額。瀏覽器送往本機的資料最多 4 MB。大書請先預覽並選少量頁面。此版未授權整本書的持續支出。
- 從「選頁或查詢工作」手動查詢。重新啟動服務後重新配對。取消需確認，已完成的部分仍可能計費。結果依 custom_id 對應，缺漏、重複、未知編號或錯誤一律不自動重送。部分成功時可檢視結果，整批隔離，禁止直接覆蓋原書。未知成本另行查帳。核對後才將完整譯文與已知費用一次寫入，來源版本或人工修改衝突會中止整個交易。
- 本機工作保存在家目錄 .bt-sol/jobs.sqlite 和瀏覽器 meta，含教材明文，請保護帳戶。完成後先核對結果與帳單，再按「清除工作檔」移除輸入、輸出及錯誤檔和本機紀錄。移除瀏覽器紀錄或刪除書籍不會取消遠端工作。中斷時若只有上傳紀錄、沒有批次編號，須在平台核對及清理，禁止重送。清除紀錄不會解除預算鎖。

## 計價與依據

2026-12-26 短上下文每百萬文字 tokens 美元價，按一般輸入／輸出排列。Terra 1／5，Sol 2／10，Astra 8／40。Batch 半價。Sol 不採 none 推理。usage 依快取讀寫與長上下文分開估價，沒有使用 Fast、延長快取或工具。計入推理後的實際輸出量可能高於預估。正式使用前重新核價。

[價格](https://developers.openai.com/api/docs/pricing) · [快取](https://developers.openai.com/api/docs/guides/prompt-caching) · [Batch](https://developers.openai.com/api/docs/guides/batch) · [Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)
