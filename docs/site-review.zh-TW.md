# 網站檢視：該修正、改善與新增的項目

檢視日期為 2026-12-20，版本為 `a2bfef28c`（2026-12 上游同步 #51 合併之後）。範圍涵蓋本 fork 的網站
<https://yennj12.js.org/ai-engineering-from-scratch/>，包含內容、結構，以及程式碼與 CI/CD。
English version: [site-review.md](site-review.md).

本檔案只存在於 fork。每個項目都有編號，PR 可以直接引用（例如 `fixes C2`）。優先順序：**P1** 是讀者現在就會
遇到的錯誤，**P2** 是明確的缺口，**P3** 是細節改善。

## 摘要

| 範圍 | P1 | P2 | P3 |
|---|---|---|---|
| 內容 | 2 | 4 | 2 |
| 結構 | 2 | 3 | 2 |
| 程式碼與 CI/CD | 0 | 7 | 3 |

建議先處理這五項：

1. **S1**：以根目錄為起點的連結在已發布的網站上會出現 404。
2. **C1**：348 課的中文內容已經和英文不一致。
3. **C2**：51 個詞彙定義的英文已改寫，中文仍是舊版。
4. **S2**：fork 的頁面向搜尋引擎宣告自己是上游網站。
5. **K2**：上游更新或翻譯落後時，沒有任何機制會通知我們。

## 1. 內容

| 編號 | 優先 | 發現 | 依據 | 建議做法 |
|---|---|---|---|---|
| C1 | P1 | 中文課程內文落後英文。 | `python3 scripts/zh_drift.py --kind content` 回報 348 個 `zh.md`、396 個區段。 | 用 `/translate-zh` 逐階段補上，每個階段或每組階段開一個 PR，做法同先前的 `i18n/zh-sync-phase-*`。先做上游改寫最多的第 13、14、19 階段。 |
| C2 | P1 | 詞彙表的中文定義已過期。 | 2026-12 同步時，上游改寫了 51 個英文定義。`i18n_curriculum.py` 把舊的中文放在新的英文鍵值底下，頁面看起來正常，內容卻和英文不同。 | 重新翻譯這 51 筆。之後讓 `i18n_curriculum.py` 在英文定義改變而中文沒跟上時報錯，或至少列出清單。 |
| C3 | P2 | 31 課沒有中文內文。 | `i18n_status.py`：542 課中有 511 課。缺少的是第 14 階段 12 課、第 13 階段 14 課、第 02 階段 3 課、第 00 與第 17 階段各 1 課。 | 補上翻譯。`i18n_status.py --next 5` 會列出順序。 |
| C4 | P2 | 31 份測驗沒有中文版。 | `quiz.json` 有 392 份，`quiz.zh.json` 有 361 份。 | 和 C3 一起翻譯：這 31 份正好是缺 `zh.md` 的那些課。 |
| C5 | P2 | `phases/` 以外的內容全是英文。 | `certifications/`（1,895 個檔案）、`interviews/`（943）、`practice/`（711）、`cheatsheets/`（314）、`compare/`（201）、`manuals/`、`projects/` 底下都沒有中文檔。中文讀者離開已翻譯的課程後，就會進到英文頁面。 | 先決定範圍。依讀者價值建議的順序：面試題、速查表、認證課程。在那之前，中文模式下於這些頁面顯示一行「本頁僅有英文」。 |
| C6 | P2 | 只有一個頁面有自己的中文字串表。 | `site/i18n-pages/` 只有 `learning-paths`，網站共有 27 個 HTML 頁面。共用字典涵蓋選單和課程名稱，不含各頁的內文。 | 先為流量最高的 `index`、`catalog`、`how-to-learn`、`about` 加上字串表。 |
| C7 | P3 | 150 課完全沒有測驗。 | 第 06–10、12、13、15、16 階段（例如第 12 階段 25 課、第 16 階段 23 課）。這是上游的內容。 | 交給上游，或把測驗貢獻給上游，再透過同步取得。不要只在 fork 撰寫：上游日後補上時會產生衝突。 |
| C8 | P3 | 六份總整專題測驗的解說是空的。 | `phases/19-capstone-projects/82`–`87` 的英文與中文都是 `"explanation": ""`。 | 回報給上游。 |

用語檢查另外回報 1,653 個警告層級的詞（`zh_terms.py`），不會擋下 CI。建議在 C1 的 PR 裡順手清掉，
不要另外做一次全面掃描，這樣每一課只需要動一次。

## 2. 結構

| 編號 | 優先 | 發現 | 依據 | 建議做法 |
|---|---|---|---|---|
| S1 | P1 | 以根目錄為起點的連結會跳出 `/ai-engineering-from-scratch/` 這層路徑。 | 27 個頁面共有 149 個 `href="/…"`：81 個是 favicon 與 touch icon，20 個 `/phase/…`，10 個 `/learn/…`，6 個 `/glossary/…`，5 個 `/how-to/…`。`https://yennj12.js.org/learn/agent-engineering/the-agent-loop` 和 `https://yennj12.js.org/favicon.svg` 都回傳 404，加上基底路徑後則正常。 | 擴充 Pages 的建置後處理步驟（`pages_aliases.mjs` 或 `pages_i18n.mjs`），把每個已建置 HTML 檔裡的 `href="/x"` 和 `src="/x"` 改寫成帶基底路徑，並加一個測試確認建置結果裡沒有殘留。這會取代 #51 為 `progress.js` 加的單點改寫。不要修改上游的範本。 |
| S2 | P1 | 網站向搜尋引擎宣告 fork 就是上游。 | `<link rel="canonical">`、sitemap 與 Open Graph 標籤都使用 `https://aiengineeringfromscratch.com`，有 42 個網站檔案寫死這個網域。Pages 建出的 `sitemap.xml` 全是上游網址。 | 二選一：(a) canonical 維持指向上游，並為 fork 加上 `noindex`，對鏡像站來說最誠實；(b) 讓 `ORIGIN` 可由環境變數設定，只讓 zh-Hant 頁面被索引並加上 `hreflang`。做 SEO 之前要先決定。 |
| S3 | P2 | 「回報」與「編輯」連結把 fork 的讀者帶到上游的 issue。 | 53 個網站檔案引用 `rohitg00`，`index.html` 就有 18 個這類連結，包含頁尾的錯誤回報。中文翻譯的問題會被開到上游，那裡沒有人能修。 | 在建置後處理步驟中，中文模式下把 issue 連結指向本 fork，或另外加一個「回報翻譯問題」連結。 |
| S4 | P2 | GitHub Pages 上載入了 Vercel Analytics。 | 9 個頁面引入 `va.vercel-scripts.com/v1/script.js`，在 Pages 上收不到任何資料。 | 在建置後處理步驟移除這個標籤。想看流量再另外加上重視隱私的分析工具。 |
| S5 | P2 | 多數頁面的中文版沒有自己的網址。 | 語言依序由 `?lang=`、`localStorage`、瀏覽器語言決定。`index.html` 沒有 `hreflang`，`lesson.html` 有兩個。 | S2 決定後，為有中文內容的頁面輸出成對的 `hreflang`。 |
| S6 | P3 | 簡潔網址是用轉址頁做的，網址列會變。 | 共 2,318 個轉址頁，每個都用 meta refresh 導向 `.html` 檔。 | 可以接受。只有在離開 GitHub Pages 或改用自訂網域時才需要重新檢視（自訂網域也會一併解決 S1）。 |
| S7 | P3 | 沒有給讀者看的頁面說明這個 fork 是什麼。 | 除了語言切換鈕，網站看起來和上游一模一樣。 | 加一段中文的「關於本版本」：這是持續維護的 fork、每月同步，以及翻譯問題要回報到哪裡。 |

## 3. 程式碼與 CI/CD

| 編號 | 優先 | 發現 | 依據 | 建議做法 |
|---|---|---|---|---|
| K1 | P2 | 部署失敗時沒有人會發現。 | 執行紀錄 `42730839622`（2026-11-10）：建置通過，但 `deploy-pages` 在建立部署六秒後以「Deployment cancelled」結束，紀錄沒有說明原因。網站停在舊版，直到有人手動執行 `workflow_dispatch` 才恢復。期間沒有重試，也沒有通知。#51 合併後的部署是成功的。 | 在 `pages.yml` 讓部署步驟重試一次，並讓 K2 的每週工作檢查 `main` 最新一次 `pages` 是否成功。 |
| K2 | P2 | 沒有任何排程工作。 | 沒有一個 workflow 使用 `schedule:`。上游六週內多了 169 個 commit，fork 是靠人工才發現的。 | 新增每週執行的 workflow，在工作摘要列出落後 `upstream/main` 的 commit 數、`zh_drift.py` 的數字與 `i18n_status.py` 的涵蓋率，並建立或更新一個追蹤用的 issue。 |
| K3 | P2 | Pages 建置用字串比對修改上游的 JavaScript。 | `pages_aliases.mjs` 取代 `progress.js` 裡的 `return '/learn/' +` 這段字面值。唯一的保護是一個在該行改變時會失敗的測試。`tts.js` 組出同樣的路徑，卻沒有被處理。 | HTML 的部分由 S1 的通用改寫取代。JS 的部分，在 `build-meta.js` 設定單一的 `window.__AIFS_BASE`，並向上游提出讀取這個值的修改。 |
| K4 | P2 | Action 的版本鎖定方式不一致。 | `actions/checkout` 有 19 處鎖定到 commit，8 處用 `@v4`；`setup-node` 與 `setup-python` 也一樣。Node 版本在 13 個工作是 24，3 個是 22，1 個是 20。沒有 `dependabot.yml`。 | 比照上游，把 fork 專屬的 workflow（`pages.yml`、`fork-tooling.yml`）鎖定到 commit，Node 統一為 24，並為 `github-actions` 加上 Dependabot。 |
| K5 | P2 | 四個 workflow 沒有逾時設定，四個沒有 concurrency 群組。 | 沒有 `timeout-minutes`：`build-book`、`curriculum`、`fork-tooling`、`pages`。沒有 `concurrency`：`build-book`、`curriculum`、`fork-tooling`、`projects`。 | 為兩個 fork 專屬的 workflow 補上這兩項。上游的檔案不要動，以免同步時衝突。 |
| K6 | P2 | CI 每次都從頭安裝相依套件。 | 14 個 workflow 中只有 3 個使用快取。`pages.yml` 在沒有 lockfile 的情況下執行 `npm install`（本儲存庫從不追蹤 lockfile）。 | 在 `pages.yml` 以 `package.json` 為鍵快取 `~/.npm`。 |
| K7 | P2 | fork 文件裡的數字已經過期。 | `CLAUDE.md` 寫 503 課（現為 542）、338 份測驗（392）、測驗程式在 59 個目錄且全在第 19 階段（實際是 7 個階段共 109 個目錄），以及 `main.*` 為 435/23/16/9（現為 py 474、ts 373、rs 45、jl 34、go 16）。 | 更新 `CLAUDE.md`。更好的做法是在 fork 的腳本加上 `--counts` 模式，讓 `fork-tooling.yml` 在文件與實際不符時失敗。 |
| K8 | P3 | 本機環境的設定沒有文件，也容易出錯。 | `package.json` 沒有 `scripts`。網站測試會呼叫 `python3`、`rustc` 和 `go`。沒有 lint 或格式化設定。 | 新增 `scripts/check-local.sh`（或 npm scripts）執行同步手冊的步驟 4，缺少工具鏈時印出缺了哪些，而不是直接失敗。 |
| K9 | P3 | `lesson.html` 是單一檔案，293 KB、7,239 行、23 個 script 標籤；每個頁面都載入 1.2 MB 的 `data.js`。 | 對 `site/` 執行 `wc`。 | 這要由上游處理。fork 的中文邏輯寫在這個檔案裡，每次同步都會衝突；搬到獨立的 `lesson-i18n.js` 可以縮小衝突範圍。 |
| K10 | P3 | PR 沒有預覽。 | `pages.yml` 會在 PR 上建置，但不上傳任何東西。 | 在 PR 上把建置好的 `site/` 上傳為 workflow artifact，讓審查者可以在本機開啟。 |

## 建議的執行順序

| PR | 項目 | 規模 |
|---|---|---|
| 1 | K1、K4、K5、K6（只動 fork 的 workflow） | 小 |
| 2 | S1、K3、S4（一次建置後改寫，附測試） | 中 |
| 3 | C2，接著是 `i18n_curriculum.py` 的防護 | 小 |
| 4 | K2（每週報告）與 K7（數字） | 小 |
| 5 之後 | 逐階段處理 C1，再做 C3 與 C4 | 大，需要多個 PR |
| 之後 | 先決定 S2，再做 S3、S5、S7、C5、C6 | 需要先做決定 |

## 數字的量測方式

```bash
python3 scripts/i18n_status.py                      # C3
python3 scripts/zh_drift.py --kind content          # C1
find phases -name quiz.json | wc -l                 # C4, C7
grep -oh 'href="/[a-z][^"]*"' site/*.html | wc -l   # S1
grep -l 'va.vercel-scripts' site/*.html | wc -l     # S4
grep -L 'timeout-minutes' .github/workflows/*.yml   # K5
```

這次沒有量測：頁面速度、無障礙（對比、鍵盤操作、中文的螢幕閱讀器標籤）與行動裝置版面。這些都需要用瀏覽器
稽核，應該各自另做一次檢視。
