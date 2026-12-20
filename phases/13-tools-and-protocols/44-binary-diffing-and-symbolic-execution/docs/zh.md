# 二進位比對與符號執行：配對函式與求解輸入

> 兩個函式之間的配對，是由一個簽章以一種品質提出的主張；一個求解出來的輸入，是一條路徑條件的一個模型。這一課把兩者都做出來，並跟 radiff2、Ghidra、angr 與 z3 對照檢查。

**類型：** 實作
**程式語言：** Python, C, x86-64 assembly, Java (one Ghidra script)
**先修單元：** 階段 13 · 33（反組譯與控制流程）、34（提升為虛擬碼）、36（重建並證明相等）
**時間：** 約 150 分鐘

## 學習目標

- 從一個目的檔與它的清單建出五種函式簽章：精確位元組、遮蔽重定位欄位後的位元組、助憶符序列、流程圖形狀，以及符號名稱。
- 執行一個 BinDiff 風格的分階段貪婪配對器 —— 只有當某個簽章在兩邊都唯一時才算配對 —— 並記錄每個配對背後的階段與品質。
- 重現這個案例：兩個位元組完全相同的函式，在載入後的映像上無法通過位元組關聯器，遮蔽之後卻能通過；並用重定位算術解釋那四個改變的位元組。
- 從 Levenshtein 距離重現 radiff2 的相似度比率，並解釋為什麼有一個比率只有在比較使用 radare2 實際走到的那 82 個位元組時才會出現。
- 在一個小型 IR 上列舉函式的路徑，為每條路徑帶著一個條件，並用有界搜尋為每個葉節點求解輸入。
- 在一個上界為符號值的迴圈上量測路徑爆炸，並把路徑數、類別與模型跟 angr 10.0.3 及 z3 5.1.0 比較。

## 問題所在

你以 `-O2` 重新建置了 `ledger.c`，並問代理跟 `-O1` 的建置相比有沒有什麼改變。代理跑了一個比對工具，回報 `grade` 被修改了，因為它在兩個載入後的程式中位元組不同。接著它把預算花在解釋一個根本不存在的變更。`grade` 的 46 個位元組在兩個目的檔中完全相同。比對工具比較的是重定位之後的映像，而 `.rodata` 在 `-O2` 程式中往後移了 0x70 個位元組，所以 `grade` 裡有一個位移量增加了 0x70。

同一個下午，你問哪個分數會讓 `grade` 回傳 4。代理讀了虛擬碼，回答「90」。那是一個答案。這個函式對 90 到 109 的每個分數都回傳 4，而問題本身沒有設定界限，所以在你需要一個集合的地方，代理給的答案只是一個樣本。

兩種失敗都來自同一個缺口。一個配對與一個求解出的輸入，各自都是一項背後有方法的主張。這一課用標準函式庫 Python 把這兩種方法做出來，並在旁邊執行生產環境的工具。工具與程式碼一致的地方，你就有兩條推導。兩者不一致的地方，你就有一個位址、一個位元組或一個界限可以去檢查。

```figure
re-44-matches-and-paths
```

## 函式簽章是一項帶有品質的主張

Flake 在 2004 年把二進位比對定義為：在兩個相似可執行檔的函式集合之間建構一個同構。Dullien 與 Rolles 在 2005 年把它延伸到基本區塊與指令。BinDiff 的概念頁描述了那項工作所產生的策略。為兩邊的每個函式計算一個屬性。在兩邊各恰好出現一次的值就是一個配對。出現不只一次的值是模稜兩可的，要在那個等價類別內用下一個屬性往下細分。沒有對應的值則保持未配對。每一輪之後，新配對的呼叫者與被呼叫者會形成小集合，下一個屬性在其中很可能是唯一的，接著用下一個屬性重複這個流程。

每種配對演算法都帶有一個品質。該頁面把原始函式位元組的雜湊配對與名稱雜湊配對評為非常好，流程圖 MD 索引與質數簽章配對（每個助憶符對應一個小質數，在整個函式上相乘）評為好，字串參照評為中等，迴圈數量或位址序列評為差。一個配對的信心程度，是產生它的那些演算法的平均品質，再以 sigmoid 加權。函式相似度大約是 25% 的已配對流程圖邊、15% 的已配對基本區塊、10% 的已配對指令，以及 50% 的流程圖 MD 索引差異，再乘上信心程度。

這一課保留其中五個屬性，以及唯一重要的那條規則：兩邊都唯一，否則不算配對。它拿掉了 MD 索引，因為概念頁只給了名稱、沒給公式，改用一個單純的度數序列代替。品質標籤保留下來，因為一個配對的好壞，取決於產生它的最弱那個事實。

## 從一筆函式紀錄得到五個簽章

比對器對每個目的檔讀兩樣東西。ELF 提供位元組、符號大小與 `.rela.*` 紀錄。`llvm-objdump -d` 清單提供指令邊界與助憶符，而第 33 課已經證明，有一個解碼器在這些目的檔的每個指令上都與這份清單相等。`function_record()` 會檢查清單上每個指令的位元組，是否等於目的檔在那個位址的位元組，不相等就拋出例外。清單過時了，就是測試資料變了。

以 `ledger-x86_64-O1.o` 中的 `grade` 為例。符號表示偏移量 0x10、大小 46，所以這筆紀錄涵蓋 0x10 到 0x3e，並排除用來對齊下一個函式的兩位元組 `nop`。

精確位元組簽章是這 46 個位元組的 SHA-256。遮蔽位元組簽章則先把每個重定位欄位清為零。這裡只有一個欄位：位於偏移量 0x36 的紀錄 `R_X86_64_PC32 .rodata+0x10`，四個位元組寬，是 0x33 那個 `leaq (%rip), %rcx` 的位移量。在 RELA 目的檔中，那四個位元組本來就是零，所以這兩種簽章在這裡每個目的檔的每個函式上都一致。遮蔽是為了下一節而存在的。

助憶符簽章對 14 個助憶符組成的序列做雜湊：

```text
movslq imulq movq sarq shrq addl addl xorl cmpl ja movl leaq movl retq
```

流程圖形狀簽章來自第 33 課的基本區塊與有型別的邊，只限於從進入點走得到的區塊。`-O1` 的 `grade` 有三個區塊、三條邊。區塊 0x10 以 `ja 0x3d` 結尾，有一條跳躍邊與一條直落邊；區塊 0x31 直落到 0x3d；0x3d 回傳。度數序列依排序列出每個區塊的（入, 出），所以簽章讀作 `3b 3e [0/2,1/1,2/0]`。對 `-O0` 的 `grade`，這筆紀錄會像第 33 課那樣，透過五個 `.rela.rodata` 項目解析間接跳躍，得到八個區塊與十一條邊，其中四條是 `table` 邊。

名稱簽章就是符號名稱。它存在時是最強的事實，建置被去除符號時則什麼都不是。

還有一個欄位會一起帶著，供後面的修補案例使用。當一個函式有指向 `.rodata` 的 `lea` 重定位、一個邊界檢查與一個索引載入時，`referenced_table()` 會像第 36 課那樣讀出那張表：`ja` 之前的 `cmpl $0x4` 給出五個項目，載入 `movl (%rcx,%rax,4), %eax` 給出每個四個位元組。對 `-O1` 的 `grade`，位於 `.rodata+0x14` 的表讀出 `1, 2, 3, 4, 4`。

## 貪婪配對器

`match_functions()` 依序執行各個階段。在每個階段，它依該階段的簽章把兩邊仍未配對的函式分組，並接受每個在兩邊各恰好有一個函式的值。配對會記錄階段、該階段的品質、其他每個也一致的簽章，以及一個相似度比率。

```python
for stage in order:
    for signature, candidates in left_groups.items():
        partners = right_groups.get(signature, [])
        if len(candidates) != 1 or len(partners) != 1:
            continue
        a, b = candidates[0], partners[0]
        agreeing = [s.id for s in STAGES if a.signatures()[s.id] == b.signatures()[s.id]]
        matches.append(Match(a, b, stage, agreeing, radare2_ratio(a.raw, b.raw), data_equal))
```

這一課的順序先跑四個結構性階段，名稱放在最後，這樣結構性階段會被測試到，之後再由名稱為它們打分數。`-O1` 對 `-O2`：

| 函式 | 階段 | 一致的簽章 | 相似度 |
|---|---|---|---|
| `percent_change` | 精確位元組 | 全部五個 | 1.000 |
| `grade` | 精確位元組 | 全部五個 | 1.000 |
| `total` | 名稱 | 只有名稱 | 0.171 |
| `grade_label` | 精確位元組 | 全部五個 | 1.000 |

`total` 從 31 個位元組、13 個指令成長到 140 個位元組、41 個指令，因為 clang 用 SSE2 把迴圈向量化，並保留了一個純量的餘數迴圈。它的形狀從五個區塊、五條邊變成十個區塊、十三條邊。沒有任何結構留下來，只有符號把兩者連在一起。

`-O0` 對 `-O1` 時，同樣的順序產生了一個錯誤的配對：

| -O0 的函式 | 在 -O1 配對到 | 階段 | 名稱一致 |
|---|---|---|---|
| `percent_change` | `grade_label` | 流程圖形狀 | 否 |
| `grade` | `grade` | 名稱 | 是 |
| `total` | `total` | 名稱 | 是 |
| `grade_label` | 未配對 | | |

`-O0` 的 `percent_change` 是一個四區塊的菱形：一個依 `before == 0` 分支的進入點、兩個分支臂，以及一個回傳的匯合點。它的度數序列是 `0/2, 1/1, 1/1, 2/0`。`-O1` 的 `grade_label` 把 `grade` 內聯進來，而邊界檢查周圍正好是同樣的菱形。這個形狀在兩邊都唯一，規則就接受了它。中等的品質標籤就是警告，而之後執行的名稱階段與它矛盾。這個錯誤配對還在右邊用掉了 `grade_label`，所以真正的 `percent_change` 與 `grade_label` 配對都保持未配對。

當真實名稱存在時，BinDiff 的順序把名稱配對當作第二個階段，程式碼裡的 `BINDIFF_ORDER` 也一樣。用那個順序，四個 `-O0` 函式全都依名稱配對到它們的 `-O1` 版本，這正是下面 Ghidra 回報的結果。這一課在示範中保留兩種順序，讓這個失敗看得見。四個節點的流程圖形狀，就是每一個在回傳前匯合的 `if` 與 `else` 的形狀。

## 位元組相同，運算元被重定位

Ghidra 在匯入目的檔時會套用重定位。因此它的位元組關聯器比較的是載入後的映像，第 36 課就是為此遮蔽了重定位欄位。`load_image()` 重現了這個匯入過程。它依標頭順序走過已配置的區段，把每個對齊到它的 `sh_addralign`，並從 0x100000 開始排列。接著它套用每筆紀錄：對 `R_X86_64_PC32` 與 `R_X86_64_PLT32` 以有號 32 位元值寫入 `S + A - P`，對 `R_X86_64_64` 以 64 位元寫入 `S + A`。

在兩個程式中，這個配置在每個區段起點上都與 Ghidra 12.1.4 一致，測試套件會拿擷取下來的 Version Tracking 輸出檢查這一點：

| 區段 | `-O1` 程式 | `-O2` 程式 |
|---|---|---|
| `.text` | 0x100000，159 位元組 | 0x100000，271 位元組 |
| `.rodata` | 0x1000a0 | 0x100110 |
| `.rodata.str1.1` | 0x1000f0 | 0x100160 |

`-O2` 的 `.text` 長了 112 個位元組，也就是 `total` 的增長，所以 `.rodata` 往後 0x70 個位元組才開始。`grade` 在兩個程式中都位於 0x100010。它在偏移量 0x33 的 `leaq`，位移量欄位位於 0x36，指令結束於 0x3a。重定位加數 0x10 加上慣常的 4，把表放在 `.rodata+0x14`。

在 `-O1` 映像中：`0x1000a0 + 0x14 - 0x10003a = 0x7a = 122`。在 `-O2` 映像中：`0x100110 + 0x14 - 0x10003a = 0xea = 234`。欄位位元組在一個映像中是 `7a 00 00 00`，在另一個中是 `ea 00 00 00`。46 個位元組中有一個不同，Levenshtein 比率是 0.978，精確位元組階段失敗。遮蔽位元組階段把這個欄位清為零，於是通過。`grade_label` 跟它的表一起移動了同樣的 0x70，所以它的位移量保持相等，在兩種視圖中都能以精確位元組通過。

Ghidra 回報了同樣的分歧。在 `-O1` 對 `-O2` 上，Exact Function Bytes Match 找到了 `percent_change` 與 `grade_label`，Exact Function Instructions Match 找到這兩個再加上 `grade`，Exact Function Mnemonics Match 找到同樣三個。指令關聯器會遮蔽運算元，這就涵蓋了位移量。這一課的映像視圖，給出的精確位元組配對正好就是 Ghidra 位元組關聯器找到的那兩個函式，給出的遮蔽位元組一致正好就是它的指令關聯器找到的那三個。測試套件斷言這兩個相等關係。

rea 6.5.0 的 `compare_functions` 對提供者的文字做逐行比對。在組合語言這個維度上，它附上了「relocation normalization is unavailable」這項限制。這一課的載入器與遮蔽提供的正是這種正規化。

## radiff2 量測的是什麼

radare2 6.2.4 附帶 `radiff2`。加上 `-AC` 時，它會分析兩個檔案，並為每個函式印出一列：左邊的大小與位址、MATCH 或 UNMATCH、一個比率，以及右邊的大小與位址。我們這幾個目的檔擷取下來的列：

| 配對 | `percent_change` | `grade` | `total` | `grade_label` |
|---|---|---|---|---|
| `-O0` 對 `-O1` | UNMATCH 0.130435 | UNMATCH 0.426829 | UNMATCH 0.106061 | UNMATCH 0.269841 |
| `-O1` 對 `-O2` | MATCH 1.000000 | MATCH 1.000000 | UNMATCH 0.171429 | MATCH 1.000000 |
| `-O1` 對 `-O1` | MATCH 1.000000 | MATCH 1.000000 | MATCH 1.000000 | MATCH 1.000000 |

radare2 原始碼中的比率是 `1 - distance / max(len_a, len_b)`，其中距離是兩個函式指紋之間的 Levenshtein 距離，而指紋是函式的基本區塊依位址順序串接起來的結果。配對門檻是 0.7。`code/main.py` 裡的 `radare2_ratio()` 在原始函式位元組上實作同一個公式，並重現 0.130435、0.106061、0.269841 與 0.171429 到小數點後六位。

它沒有重現 `-O0` 的 `grade` 的 0.426829。在函式的 118 個位元組上，比率是 0.296610。radare2 在大小欄印的是 `118`，它的指紋卻比較短。沒有套用重定位，它就無法解析跳躍表，所以它的分析只走到進入區塊、以 `jmpq *%rax` 結尾的區塊、default case，以及回傳：82 個位元組，正是第 33 課單純的遞迴下降所認定的那 82 個。這 82 個位元組與 `-O1` 那 46 個位元組之間的 Levenshtein 距離是 47，而 `1 - 47/82 = 0.426829`。加上 `-e bin.relocs.apply=true` 時，radare2 會找到全部 118 個位元組並印出 0.288136，這等於這一課在重定位後映像上的比率 —— 在那裡，四個位移量位元組與目的檔中的零欄位不同。兩個工具只有在比較同樣的位元組時才會一致，而大小欄並沒有說明放進去的是哪些位元組。

`-O` 把指紋限制在操作碼位元組上，並把運算元清為零。`-O0` 對 `-O1` 的比率上升到 0.239130、0.512195、0.303030 與 0.523810，而 `-O1` 對 `-O2` 的 `total` 上升到 0.192857。也有整個檔案的距離：`-s`（Myers）回報兩個目的檔之間相似度 0.956、距離 162，`-ss`（Levenshtein）則是 0.927 與 137。這些數字包含標頭、符號表與重定位區段，對函式什麼都沒說。

## Ghidra Version Tracking 關聯器

Ghidra 的 Version Tracking 工具用關聯器把來源程式配對到目的程式。函式關聯器有 Exact Function Bytes Match、Exact Function Instructions Match（遮蔽運算元）、Exact Function Mnemonics Match，以及 Duplicate Function Instructions Match（1:N 與 N:M）。資料關聯器有 Exact、Duplicate 與 Similar Data Match。符號關聯器以精確、重複或相似度來配對名稱。參照關聯器利用已接受的配對找到更多配對。函式必須在目的程式中已定義，最小函式長度預設為 10 個位元組。Auto Version Tracking 依序執行 Exact Symbol Name、Exact Data、Exact Function Bytes、Exact Function Instructions、Exact Function Mnemonics、Duplicate Function Instructions，然後是一個參照關聯器，並為已接受的配對建立隱含配對。BSim 關聯器是在 11.2 加入的。

這一課以無頭模式擷取了這些關聯器。`capture_ghidra_vt.sh` 把三個目的檔匯入一個專案，並執行 `ListVersionTrackingMatches.java` —— 一個繼承 `AbstractGhidraVersionTrackingScript` 的簡短腳本，它依路徑開啟來源與目的程式，以 Auto Version Tracking 的順序執行六個非參照關聯器，並為每個區塊、函式、關聯器與配對印出一行。這一節的每個數字都來自那兩個文字檔。

| 關聯器 | `-O0` 到 `-O1` | `-O1` 到 `-O2` |
|---|---|---|
| Exact Symbol Name Match | 4 個函式 | 4 個函式、5 個資料項（`labels.rel`、`.L.str.1` 到 `.L.str.4`） |
| Exact Data Match | 0 | 0 |
| Exact Function Bytes Match | 0 | 2（`percent_change`、`grade_label`） |
| Exact Function Instructions Match | 0 | 3（加上 `grade`） |
| Exact Function Mnemonics Match | 0 | 3 |
| Duplicate Function Instructions Match | 0 | 0 |

`-O0` 與 `-O1` 之間每個函式都變了，所以只有名稱配對成功，這也是這一課的配對器在 BinDiff 順序下給出的結果。每個配對都印出相似度 1.000 與信心程度 10.000。說明頁把精確關聯器描述為相似度 1.0、信心程度 1.0，所以印出的信心程度用的是什麼尺度，是一個這一課記錄下來、但沒有解決的開放問題。

Tools 底下的 Program Differences 則是另一回事。它在相同位址上，比較兩個具有相同位址空間的程式的位元組、標籤、程式碼單元、參照、註解與函式。它是一種依位址對齊的比對，任何移動過的東西它都配對不到。

## Diaphora 與 Binary Ninja，根據它們的文件

Diaphora 是一個 IDA Pro 外掛，2015 年首次發布，截至 2026-08-18 版本為 3.4.2。它從 2.0 起採 AGPL-3.0 授權，需要 IDAPython，所以只能在 IDA Home 或 IDA Pro 中執行，不能在 IDA Free 中執行。它把每個資料庫匯出成 SQLite，並以 SQL 查詢執行它的啟發式規則。每條啟發式規則有一個名稱、一個 Best、Partial 或 Unreliable 的類別、一種比率型別，以及選用的旗標，例如 SAME_CPU 或 SLOW。目前原始碼中的名稱讀起來就像這一課的各個階段，只是更多：Bytes hash、Same address and mnemonics、Same cleaned assembly、Mnemonics small-primes-product、Same nodes, edges, loops and strongly connected components、Topological sort hash，以及需要 Hex-Rays 反編譯器的虛擬碼模糊雜湊。它的發布說明顯示了調校的歷程：緩慢的啟發式規則只在大約 2,000 個函式以下才執行，而「Same graph」被移到了 unreliable 類別。那次移動，就是這一課的四區塊菱形在大規模下的樣子。

2026-09-03 發布的 Binary Ninja 6.0 新增了 Binary Similarity，這是一個帶有提供者與解析器的框架。它附帶 BinDiff 作為結構性提供者，以及 WARP 用於能容忍可重定位運算元的精確函式配對；它的指南說，當函式除了可重定位指令外都相符時用 WARP，當函式在重新編譯後仍保持結構上的關聯時用 BinDiff。這項功能只在 Ultimate 版中提供。Binary Ninja 在這裡沒有套件管理器可以安裝，也沒有執行過，所以這一段完全來自它的文件，沒有其他來源。

BinDiff 本身從 2023-09-25 起以 Apache-2.0 開源，最新發布是 v8。它需要一個反組譯器與 BinExport 外掛，後者支援 IDA Pro 9.4 或更新版本、Binary Ninja 與 Ghidra。對學習者來說，免費的路線是 Ghidra 加 BinExport 加 BinDiff 命令列。這一課沒有執行它，而它的練習實驗要你去做。

## 程式碼相同，常數不同

第 36 課保留了一個 `grade` 的候選重建版本，它的表最後一個項目是 3，而原版是 4。`grade_case10_wrong.o` 的 46 個程式碼位元組與 `-O1` 的 `grade` 相同。配對器以精確位元組把它們配成一對，每個簽章都一致。參照表檢查透過其中一個重定位讀出 `1, 2, 3, 4, 4`，透過另一個讀出 `1, 2, 3, 4, 3`，並回報 `dataEqual: false`。另外三個 `-O1` 函式在左邊保持未配對，因為候選目的檔只有一個函式。

這就是修補分析的形狀。一個停在位元組層級的函式比對工具，會說什麼都沒變。Ghidra 的 Exact Data Match 與 BinDiff 的字串參照配對，就是為了同樣的理由而存在。這一課的版本很小：對每一對已配對的函式，比較每個函式的重定位所指向的位元組，數量取自邊界檢查，寬度取自載入指令。

## 符號執行：路徑、條件、求解器

King 在 1976 年描述了符號執行。輸入變成符號。每個陳述式更新一個符號儲存區。每個分支為路徑加上一個條件，而求解器判定這條路徑是否可行，並產生一個會沿著它走的具體輸入。一個帶分支的函式變成一棵路徑樹，而葉節點是一個附帶條件的回傳。

Baldoni、Coppa、D'Elia、Demetrescu 與 Finocchi 在 2018 年對這個領域做了綜述。他們的第 5 節把路徑爆炸列為核心成本：執行器可能在每個分支分岔，所以狀態數量可能隨分支數量呈指數成長，而上界取決於符號輸入的迴圈會產生無界的路徑集合。他們列出的緩解方法有：在每個分支求解以修剪不可實現的路徑、函式與迴圈的摘要、狀態合併，以及低估近似。混合執行（concolic execution）同時以具體與符號的方式執行程式，記錄具體執行過程中的條件，否定其中一個，再向求解器要下一個輸入。DART（2005）、CUTE（2005）與 SAGE（2008）是被點名的系統。

KLEE（Cadar、Dunbar、Engler，OSDI 2008）是一個建立在 LLVM bitcode 之上的符號虛擬機，所以它的輸入是 `clang -emit-llvm` 的輸出，而不是二進位檔。它附帶一個 POSIX 環境模型與一個重播函式庫。在 89 個 GNU coreutils 程式上，它達到 84.5% 的行覆蓋率，相較之下開發者的測試是 67.7%，並找到 56 個嚴重的錯誤。KLEE 3.2 於 2025-12-23 以 NCSA 授權發布，建議搭配 LLVM 16。

angr 在二進位檔上運作。`angr.Project` 持有一個 CLE 載入器（負責對應目的檔並套用重定位）、一個把區塊轉成 VEX IR（`block.vex`）的提升器（也可改用 pypcode），以及一個產生狀態的工廠。`SimState` 持有暫存器、記憶體與一個求解器。`SimulationManager` 逐步推進名為 `active`、`deadended`、`found`、`avoided` 與 `errored` 的狀態堆（stash），而 `explore(find=..., avoid=...)` 包裝了它。每一步依序執行這些引擎：failure、syscall、hook、處理具體資料的 unicorn，以及作為退路的 VEX。claripy 是建立在 Z3 之上的求解器前端，在 angr 10.0 中是一個內附的 Rust 實作，以 `from angr import claripy` 匯入。angr 10.0.3 於 2026-10-10 上傳，採 BSD-2-Clause 授權，需要 Python 3.12 或更新版本。Z3 5.1.0 於 2026-08-16 以 MIT 授權發布，是 angr、Triton 以及 KLEE 的選用後端背後的求解器。

## 建立在第 34 課 IR 上的小型執行器

`code/main.py` 中的執行器使用一個小型 IR，陳述式的形狀與第 34 課相同：`Assign`、`Branch`、`Jump`、`Return`，再加上第 34 課練習實驗所要求的 `Switch` 終止子。運算式有 `Const`、`Var`、帶寬度的 `Bin`、`Cast`、從具名具體表讀取的 `Load`，以及 `Not`。四個測試資料函式是以手動提升的，層級相當於第 34 課在化簡之後所達到的程度 —— 在那裡，`0x66666667` 乘法已經變成 `score / 10` —— 而每個 IR 區塊都列出它來源的指令位址。`check_ir_against_listing()` 斷言這些位址恰好各涵蓋函式清單一次。

`-O0` 的 `grade` 在這個 IR 中：

```text
0x30: local_8 = score; local_10 = score / 10 - 6; if (local_10 >u 4) goto 0x9a else 0x62
0x62: switch local_10 -> 0x91, 0x88, 0x7f, 0x76, 0x76
0x76: local_4 = 4; goto 0xa1        0x7f: local_4 = 3; goto 0xa1
0x88: local_4 = 2; goto 0xa1        0x91: local_4 = 1; goto 0xa1
0x9a: local_4 = 0                    0xa1: return local_4
```

switch 目標來自 `jump_table_targets()`，與第 33 課相同的重定位算術，所以 IR 讀的是測試資料本身。

`execute()` 維護一個路徑狀態的工作清單。一個狀態包含目前的區塊、區塊的軌跡、條件清單，以及一個把每個變數對應到輸入運算式的環境。`Assign` 把環境代入來源並存下結果。`Branch` 把環境代入條件，然後問求解器兩次：一次加上這個條件，一次加上它的否定。求解器無法滿足的那一邊會被丟掉，這就是綜述中描述的積極修剪。`Switch` 依目標把表項目分組，並為每個不同的目標分岔一次，條件是那些項目等式的析取 —— angr 處理符號跳躍目標也是這麼做的。`Return` 把環境代入回傳值並關閉葉節點。軌跡長度超過步數上限時，這條路徑會被標記為截斷並停止。

手動沿著通往 `return 4` 的路徑走一遍。進入點指派 `local_10 = score / 10 - 6`。分支條件 `local_10 >u 4` 在這條路徑上為假，所以條件清單包含 `!(score / 10 - 6 >u 4)`。switch 項目 3 與 4 都指向 0x76，所以分岔到 0x76 時加上 `score / 10 - 6 == 3 || score / 10 - 6 == 4`。區塊 0x76 指派 `local_4 = 4`，跳到 0xa1，而回傳代入後得到 `4`。葉節點就是那個條件與那個值組成的一對。

求解器是 `BoundedSearch`。它為每個輸入持有一個有限的定義域，列舉這些定義域的乘積，並以 C 語意評估每個約束：32 位元環繞、截斷除法、有號與無號比較，以及算術或邏輯位移。除以零，或表索引超出表的範圍，都會讓那組指派不滿足約束。當 `score` 在 -200 到 1200 之間時，`grade` 的五條路徑花費 44,460 次評估，只要幾毫秒。為每個葉節點求解輸入集合，得到：

| 葉節點 | 回傳 | 條件 | 界限內的分數 |
|---|---|---|---|
| 0x76 | 4 | `!(q >u 4) && (q == 3 \|\| q == 4)` | 90 到 109，20 個輸入 |
| 0x7f | 3 | `!(q >u 4) && q == 2` | 80 到 89，10 個輸入 |
| 0x88 | 2 | `!(q >u 4) && q == 1` | 70 到 79，10 個輸入 |
| 0x91 | 1 | `!(q >u 4) && q == 0` | 60 到 69，10 個輸入 |
| 0x9a | 0 | `q >u 4` | 1,351 個輸入，界限內的其餘部分 |

`q` 代表 `score / 10 - 6`。`-O1` 的 `grade` 也得出同樣的類別；在那裡 IR 有兩條路徑 —— 回傳 `lookup_14[q]` 的查表路徑，以及回傳 0 的預設路徑 —— 而問題就變成對回傳值的約束，因為沒有 case 區塊可以抵達。表 `lookup_14` 是從目的檔 `.rodata` 的 0x14 讀出的。

界限就是這個方法的極限。有界搜尋在它的定義域內是完備的，在定義域外則一聲不吭。在 -200 到 1200 之內，沒有任何 60 到 109 的分數回傳 0，也沒有任何 110 以上的分數回傳非零值。z3 對全部 2^32 個分數證明了這兩點，而下一節會顯示這兩種方法在哪裡回傳不同的見證。

## 量測路徑爆炸

`-O1` 的 `total` 就是第 33 課的迴圈：一個對 `count` 的測試、一個加上 `values[rdx]` 並遞增 `rdx` 的迴圈本體，以及在 `rdx != rcx` 時跳回本體的 `jne`。在 IR 中，`rcx` 是 `zext64(count)`，`rdx` 從 0 開始。每次經過回邊時都會依 `rdx != count` 分岔，而 `rdx` 是常數，所以 `count = c` 的路徑會執行本體 `c` 次然後離開。把 `count` 限制在 0 到 2 時，執行器找到 3 條路徑。0 到 4 時找到 5 條，0 到 8 時找到 9 條。每條路徑都回傳它的次數的三角和：(0, 0)、(1, 1)、(2, 3)，一直到 (8, 36)。angr 在三個最佳化等級都回報 3、5 與 9 個 deadended 狀態，以及同樣九組次數與總和 —— 包括 `-O2`，它的向量迴圈需要至少 8 的次數，因此在這個範圍內從不改變路徑數量。

沒有界限時，執行器永遠不會結束，因為每多一次迭代就多一條可行路徑。這一課每條路徑 24 個區塊的上限，在 `count` 最多 64 的情況下執行，回傳 22 條路徑、截斷 2 條，並且從未開始存在的 65 條中的另外 41 條。報告給出這三個數字。求解成本也會成長：界限 2 時 33 次評估，4 時 115 次，8 時 531 次，有上限的那次執行則是 6,900 次。

## angr 與 z3 回答同樣的問題

`capture_angr.py` 在三個目的檔上執行了 angr 10.0.3。CLE 用 ELF 後端把每個可重定位目的檔載入到 0x400000，為 `-O0` 套用 13 個重定位、為其他兩個套用 8 個，並解析了四個符號。對帶有一個符號 64 位元引數的 `grade`，`run()` 在 `-O0` 結束時有 5 個 deadended 狀態，在 `-O1` 與 `-O2` 各有 2 個，分別花了 0.475、0.408 與 0.318 秒。對每個 deadended 狀態加上 `eax == v`，並向求解器要有號的最小值與最大值，在每個等級上，`v` 為 1 到 4 時分別得到 60 到 69、70 到 79、80 到 89 與 90 到 109，`v` 為 0 時得到 -2147483648 到 2147483647。兩項交叉檢查都是 unsat。

抵達某區塊的形式在 `-O0` 的 `grade` 上使用 CFGFast（它列出第 33 課找到的八個區塊），再對存入 4 的區塊執行 `explore(find=0x400076)`。它在 0.47 秒內找到一個狀態，另有三個仍為 active，引數的最小值為 90、最大值為 109，樣本為 91、93、94、97 與 101。

對 `percent_change`，得到兩個 deadended 狀態，約束分別是 `before[31:0] != 0` 與 `before[31:0] == 0`。向非零狀態要 `eax == 50`，在 `-O0` 得到 `before = 21055744, after = 332315210`，在 `-O1` 得到 `40566804, 834296877`，在 `-O2` 得到 `-24484867, 993934694`。在 -16 到 16 內的有界搜尋回答 `before = -10, after = -15`。拿同樣的問題在第 34 課的清單上問 z3，它回答 `before = -25092599, after = 305712160`。測試套件用 IR 評估器評估全部五組，每一組都得到 50。一個模型證明輸入存在，但它不是那個輸入，三個正確的工具給出了三個不同的輸入。

`capture_z3.py` 用 32 位元的位元向量為 `grade` 的 `-O1` 清單建模，包括乘法、兩次位移與那張表，並再問了四個問題。清單在某個 32 位元分數上與原始碼的 `switch` 不同：0.068 秒內得到 unsat，所以編譯後的函式在全部 2^32 個輸入上都等於原始碼。清單與第 36 課的門檻重建版本不同：在分數 706346536 時為 sat，此時 `score / 10` 是 70634653，switch 落到 default，而門檻版本回傳 4。把同樣的差異限制在 0 到 109：unsat，這就是為什麼第 36 課的網格看不到它。對 `percent_change`，`before == 3` 且結果為 -133 在 `after = 1073741823` 時為 sat，也就是第 36 課的溢位格；而有界搜尋在它的定義域內找到第二個見證 `after = -1`，此時 `(-1 - 3) * 100 / 3` 截斷為 -133，完全沒有溢位。

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/44-binary-diffing-and-symbolic-execution
python3 code/main.py
```

輸出是一份 JSON 報告。`diffs` 存放 `-O0` 對 `-O1` 與 `-O1` 對 `-O2` 的目的檔配對與載入映像配對，外加以 BinDiff 順序處理的 `-O0` 配對。`toolComparison` 為每個函式把這一課的階段，跟 radiff2 的判定與比率以及 Ghidra 的關聯器並排放在一起。`patch` 是 `grade_case10_wrong.o` 的案例。`radare2Ratios` 重現 radiff2 的數字，`gradeRelocationCase` 顯示配置與兩個位移量，`symbolic` 存放路徑、類別與爆炸計數。

依這個順序閱讀 `code/main.py`：

1. `ElfObject` 讀取區段、符號與 `.rela.*` 紀錄。`parse_listing()` 讀取 `llvm-objdump` 文字。
2. `jump_table_targets()` 與 `build_cfg()` 給出可抵達的區塊與有型別的邊。`FunctionRecord.signatures()` 建出五個簽章。
3. `load_image()` 排列已配置的區段，並套用 `S + A - P` 與 `S + A`。
4. `match_functions()` 是分階段的配對器。`levenshtein()` 與 `radare2_ratio()` 給出相似度。
5. `parse_radiff2()` 與 `parse_ghidra_vt()` 讀取擷取下來的工具輸出以供比較。
6. `evaluate()`、`substitute()` 與 `BoundedSearch` 是運算式語意與求解器。
7. `execute()` 列舉路徑。`solve_returns()` 為每個葉節點求輸入集合。
8. `grade_ir_o0()`、`grade_ir_o1()`、`percent_change_ir_o1()` 與 `total_ir_o1()` 是手動提升的結果，附有它們的指令位址。

另外還有三個指令。`python3 code/main.py diff A.o B.o` 比對兩個旁邊放著清單的目的檔，`--image` 則比對它們的載入映像。`python3 code/main.py paths grade O0` 印出一個函式的路徑與類別，`paths total 8` 則印出帶界限的迴圈。`python3 code/main.py figure-data` 印出互動圖表內嵌的資料。

## 框架應用

在你自己程式的兩個建置上，依這個順序使用比對器與執行器。

1. 為每個目的檔擷取一份清單，讓 `function_record()` 拿它跟位元組核對。在做任何其他事之前，先把清單修好。
2. 先比對目的檔。閱讀每個配對的階段，在第二個簽章也一致之前，把流程圖形狀配對當成建議。
3. 比對載入映像。一個從精確位元組掉到遮蔽位元組的函式，是相對於它的資料移動了，而位移量算術會指出是哪個區段移動了。
4. 對每個配對，比較被參照的表。程式碼相同、常數不同，就是被修改過的函式。
5. 執行名稱階段並比較。當建置帶有符號時，執行 BinDiff 順序，並只用結構性結果來為各階段打分數。
6. 當工具回報一個比率時，在拿它跟你自己的比率比較之前，先弄清楚放進去的是哪些位元組。
7. 對你想要求輸入的函式，寫出每個陳述式對應一個位址的 IR，為每個符號迴圈計數器設定界限後執行 `execute()`，並求解每個葉節點。回報結果時附上界限。
8. 有 angr 或 z3 可用時，把同樣的查詢也跑一遍，並比較類別的邊界。一個樣本只是一個模型。

## 互動實驗

### 實驗 A：手動算出五個簽章

在 `code` 目錄中開啟 Python：

```bash
cd phases/13-tools-and-protocols/44-binary-diffing-and-symbolic-execution/code
python3 -q
```

執行：

```python
from main import *
grade = {r.name: r for r in fixture_records("ledger-x86_64-O1.o")}["grade"]
grade.raw.hex(" ")
grade.masked_bytes() == grade.raw
grade.mnemonics
grade.cfg_shape()
grade.signatures()
```

在印出 `grade.raw` 之前，先寫下函式偏移量 0x26 的四個位元組。然後在 `ledger-x86_64-O0.o` 的 `grade` 上執行同樣的幾行，數一數 `grade.edges` 中的 `table` 邊。

### 實驗 B：看重定位如何破壞位元組雜湊

```python
case = grade_relocation_case()
case["layout"]
case["displacements"], case["rodataShift"]
case["objectBytesEqual"], case["imageBytesEqual"], case["maskedImageBytesEqual"]
```

在讀 `displacements` 之前，先在紙上算出 `0x100110 + 0x14 - 0x10003a`。然後把 `load_image()` 中的基底改成 0x400000，確認位移量不會改變，因為兩個運算元一起移動。

### 實驗 C：錯誤的配對，以及避開它的順序

```python
report = diff_fixtures("ledger-x86_64-O1.o", "ledger-x86_64-O2.o")
[(m.left.name, m.right.name, m.stage) for m in report.matches]
report = diff_fixtures("ledger-x86_64-O0.o", "ledger-x86_64-O1.o")
[(m.left.name, m.right.name, m.stage, m.names_agree) for m in report.matches]
report = diff_fixtures("ledger-x86_64-O0.o", "ledger-x86_64-O1.o", stages=BINDIFF_ORDER)
[(m.left.name, m.right.name, m.stage) for m in report.matches]
```

對 `-O0` 印出 `records(...)["percent_change"].cfg_shape()`，對 `-O1` 印出 `grade_label` 的，並讀出兩個度數序列。然後寫一個第六階段，對排序後的助憶符做雜湊，讓順序不再重要，看看它能不能把兩者區分開。

### 實驗 D：路徑與界限

```python
report = grade_paths("O0")
[(p["trace"], p["condition"], p["returns"]) for p in report["paths"]]
report["returns"]["4"]
total_paths(2), total_paths(4), total_paths(8)
total_paths(64, step_limit=24)["truncated"]
```

把 `SCORE_DOMAIN` 改成 `range(0, 110)`，重新執行 `grade_paths("O0")`。0 的類別縮小到 60 個輸入，而兩項交叉檢查仍然成立。然後把定義域設成 `range(90, 100)`，看看哪些葉節點完全沒有模型。

## 練習實驗

在測試資料上執行 BinDiff，並把它跟你已經有的三個結果比較。

要求：

- 在 Ghidra 12.1.4 中安裝 BinExport 擴充功能，並匯出三個 ledger 程式。記錄 BinExport 的發布標籤與 Ghidra 版本。
- 安裝 BinDiff 8 命令列，並用只算相似度的選項產生 `-O0` 對 `-O1` 與 `-O1` 對 `-O2` 的結果。
- 把每個函式的相似度與信心程度擷取到 `code/fixtures/`，並把確切的指令寫進 `build_fixtures.sh`。
- 為 `tool_comparison()` 擴充一個 `bindiff` 欄，並加上一個測試，比較 BinDiff 在 `-O1` 對 `-O2` 上的配對集合與這一課的遮蔽位元組集合。
- 寫一段話，說出 BinDiff 對 `grade` 用的是哪個演算法，以及它是否比較了載入映像。

成功的標準是：示範為每個函式印出四個工具欄，而新的測試陳述一個相等關係，或一個有解釋的差異。

## 課程產物

這一課包含 `outputs/skill-binary-diffing-and-symbolic-execution.md`。用它把兩個建置與一個函式，變成一份分階段的比對結果（每個配對都標明品質）、對每個未配對或已改變函式的解釋，以及一份路徑報告（每個葉節點都有求解出的輸入集合，以及產生它的界限）。

## 驗證成果

執行示範與測試套件：

```bash
cd phases/13-tools-and-protocols/44-binary-diffing-and-symbolic-execution
python3 code/main.py
python3 -m unittest discover -s code/tests -v
```

驗證應證明：

- 符號表給出四個函式，大小在 `-O0` 為 46、118、66、39，在 `-O1` 為 16、46、31、63，在 `-O2` 為 16、46、140、63
- `-O1` 目的檔的 `.rela.text` 紀錄，描述結果與 `llvm-objdump -r` 印出的相同
- 清單上的每個指令都位於它的符號範圍內，位元組等於目的檔中的位元組，而改變一個位元組就會拋出例外
- `-O1` 的 `total` 有五個區塊、五條邊與一個自我迴圈，且它的形狀字串是確定性的
- `-O0` 的 `grade` 從 `.rela.rodata` 救回五個跳躍表目標，並有八個區塊與十一條邊
- 沒有那張表時，`-O0` 的 `grade` 在四個區塊中只走到 82 個位元組
- `-O0` 的 `percent_change` 與 `-O1` 的 `grade_label` 有相同的四區塊形狀
- 精確雜湊與遮蔽雜湊在可重定位目的檔的每個函式上都一致
- `-O1` 與 `-O2` 有三個函式位元組相同，`-O0` 與 `-O1` 則一個都沒有
- `grade` 的參照表讀出 `1, 2, 3, 4, 4`，候選版本的讀出 `1, 2, 3, 4, 3`
- 載入器把 `.text`、`.rodata` 與 `.rodata.str1.1` 放在 Ghidra 在兩個程式中放置它們的位置
- `R_X86_64_PC32` 以 `S + A - P` 寫入並得到位移量 122，而 `.data` 中的 `R_X86_64_64` 項目得到字串位址
- `grade` 的位元組在目的檔中一致，在映像中因 0x70 的位移而不同，遮蔽後恢復配對
- `-O1` 對 `-O2` 以精確位元組配對三個函式，`total` 則依名稱配對；映像視圖以遮蔽位元組配對 `grade`，相似度為 1 - 1/46
- 這一課的順序在 `-O0` 對 `-O1` 上產生一個錯誤的流程圖形狀配對，而 BinDiff 順序把四個全都依名稱配對
- 修補候選版本在位元組上配對成功，在參照資料上失敗
- Levenshtein 比率重現 0.130435、0.106061、0.269841、0.171429、在 82 個位元組上的 0.426829，以及 radiff2 在套用重定位時印出的重定位後位元組比率
- radiff2 的 MATCH 集合等於精確位元組階段，而 Ghidra 的位元組與指令關聯器等於映像視圖的精確與遮蔽集合
- Ghidra 在 `-O0` 對 `-O1` 上只找到名稱，每個配對的相似度為 1.0、信心程度為 10.0
- 手動提升的 IR 恰好涵蓋清單上的每個指令一次，而評估器遵循 C 語意
- `grade` 在 `-O0` 有五條帶 switch 條件的路徑，在 `-O1` 有兩條，類別相同
- 有界的類別 60 到 69、70 到 79、80 到 89、90 到 109，與 angr 在三個等級上的結果以及 z3 的結果相同，有 5 與 2 個 deadended 狀態，抵達某區塊的範圍是 90 到 109
- 兩項交叉檢查在界限內、在 angr 中、在 z3 中都沒有模型，而 z3 證明清單等於原始碼的 switch
- 來自有界搜尋、angr 與 z3 的每個 `percent_change` 模型，都評估為所要求的值
- `total` 給出 3、5、9 條路徑與三角和，與 angr 相同，而步數上限回傳 22 條並截斷 2 條
- 圖表資料帶有兩種視圖、重定位數字，以及五個葉節點與它們的輸入集合，而網站模組內嵌的是同樣的資料

## 生產環境的失敗模式

| 失敗 | 薄弱的工具回報什麼 | 分析必須證明什麼 |
|---|---|---|
| 在載入映像上做位元組雜湊 | 在兩個程式碼完全相同的建置之間回報「grade modified」 | 欄位偏移量、兩個位移量與區段的位移；遮蔽雜湊是相符的 |
| 在可重定位目的檔上做遮蔽雜湊 | 「遮蔽沒有造成任何差別」 | 那些欄位本來就是零；變更由重定位紀錄與被參照的常數帶著 |
| 只看流程圖形狀 | 一對信心十足、其實毫無關係的函式 | 有第二個簽章一致，或名稱矛盾而配對被丟棄 |
| 在去除符號的建置上先比名稱再比結構 | 什麼都配對不到 | 結構性階段與它們的品質，以及未配對清單 |
| 跨工具比較比率 | 「radiff2 說 0.43，這一課說 0.30」 | 每一邊各對哪些位元組做了指紋；沒有重定位時 82 個位元組，有的話 118 個 |
| 程式碼相同、常數不同 | 「精確配對」 | 透過重定位與邊界檢查讀出的那張表 |
| 把一個模型當成那個輸入回報 | 「分數是 90」 | 90 到 109 這個類別與它的數量，以及找到它時的界限 |
| 把有界搜尋的結果當成 unsat 回報 | 「沒有任何輸入會得到 -133」 | 只在界限內是 unsat；z3 在界限外找到 1073741823 |
| 沒有界限的符號迴圈 | 逾時 | 界限或上限，以及回傳、截斷與從未開始的路徑數 |
| 把封閉工具描述成已執行 | 沒有擷取紀錄的數字 | 一份帶有指令與版本的擷取檔，或一句說明「僅根據文件」的話 |

## 維運準則

一次只用一個簽章配對，只接受在兩邊都唯一的值，並把階段與它的品質跟配對一起保存。同時比對目的檔與載入映像，並解釋每個在兩者之間改變了階段的函式。在每個分支都用求解器來列舉路徑，為每個符號迴圈設定界限，並回報輸入集合與它的界限。沒有界限的單一模型只是一個樣本。

## 延伸閱讀

- [BinDiff 概念：配對策略、演算法與品質評等](https://github.com/google/bindiff/blob/main/docs/concepts.md)
- [BinDiff 儲存庫與 v8 開源版本](https://github.com/google/bindiff/releases/tag/v8)
- [BinExport README：IDA Pro、Binary Ninja 與 Ghidra 匯出器](https://github.com/google/binexport)
- [Flake, "Structural Comparison of Executable Objects" (DIMVA 2004) 與 Dullien, Rolles, "Graph-based comparison of Executable Objects" (SSTIC 2005)，收錄於 BinDiff 儲存庫](https://github.com/google/bindiff/tree/main/docs/papers)
- [Diaphora README 與啟發式規則原始碼](https://github.com/joxeankoret/diaphora)
- [Ghidra Version Tracking 關聯器說明頁](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Features/VersionTracking/src/main/help/help/topics/VersionTrackingPlugin/VT_Correlators.html)
- [Ghidra Auto Version Tracking 說明頁](https://www.ghidradocs.com/11.0_PUBLIC/help/VersionTracking/help/topics/VersionTrackingPlugin/VT_AutoVT.html)
- [Ghidra 12.1.4 發布](https://github.com/NationalSecurityAgency/ghidra/releases)
- [Binary Ninja 6.0 "Krypton" 發布說明](https://binary.ninja/2026/09/03/binary-ninja-6.0-krypton.html) 與 [Binary Similarity 使用指南](https://docs.binary.ninja/guide/similarity.html)
- [radare2 book：radiff2](https://book.rada.re/tools/radiff2/intro.html) 與 [radare2 6.2.4 原始碼](https://github.com/radareorg/radare2/releases/tag/6.2.4)
- [King, "Symbolic execution and program testing" (CACM 1976)](https://dl.acm.org/doi/10.1145/360248.360252)
- [Baldoni et al., "A Survey of Symbolic Execution Techniques" (ACM Computing Surveys 2018)](https://dl.acm.org/doi/10.1145/3182657)
- [Cadar, Sen, "Symbolic execution for software testing: three decades later" (CACM 2013)](https://dl.acm.org/doi/10.1145/2408776.2408795)
- [Cadar, Dunbar, Engler, "KLEE: Unassisted and Automatic Generation of High-Coverage Tests for Complex Systems Programs" (OSDI 2008)](https://www.usenix.org/legacy/events/osdi08/tech/full_papers/cadar/cadar.pdf) 與 [KLEE 3.2 發布](https://github.com/klee/klee/releases/tag/v3.2)
- [Shoshitaishvili et al., "SoK: (State of) The Art of War: Offensive Techniques in Binary Analysis" (IEEE S&P 2016)](https://oaklandsok.github.io/papers/shoshitaishvili2016.pdf)
- [angr 文件：載入、模擬管理器與模擬管線](https://docs.angr.io/en/latest/core-concepts/toplevel.html) 與 [PyPI 上的 angr 10.0.3](https://pypi.org/project/angr/)
- [Z3 5.1.0 發布](https://github.com/Z3Prover/z3/releases/tag/z3-5.1.0)
- [Triton 動態二進位分析函式庫](https://github.com/JonathanSalwan/Triton)
- [System V Application Binary Interface, AMD64 Architecture Processor Supplement, Table 4.9: Relocation Types](https://gitlab.com/x86-psABIs/x86-64-ABI)
