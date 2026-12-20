# 重建並證明相等：差異測試、位元組比對與證據迴路

> 通過你自己的測試，只證明了在你的測試上意見一致；要證明相等，需要一張觸及每個邊界的輸入網格，以及在遮蔽重定位之後仍然相符的位元組。

**類型：** 實作
**程式語言：** Python, C, TypeScript
**先修單元：** 階段 13 · 34（提升為虛擬碼）、階段 13 · 35（證據、信心程度與未知）
**時間：** 約 110 分鐘

## 學習目標

- 依照指令清單寫出一份重建，並指名它來自哪一筆證據紀錄。
- 建一張輸入網格，每種風險各一類：零值防護、負值、截斷除法、32 位元溢位，以及除法陷阱。
- 在同一支程式裡執行原版與重建版，記下每一格的結果，陷阱也算在內。
- 用原本的旗標重新編譯重建版，在遮蔽重定位欄位之後比對函式的位元組。
- 讀出重定位指向的常數並加以比對，讓一個寫錯的字面值無法過關。
- 從一個小型 stdio 用戶端驅動 rea 的 MCP 伺服器，並記下每一步與它的證據 id。
- 產出一份失敗即關閉的證明紀錄，它的 id 是對其主張與證據連結計算出的雜湊值。

## 問題所在

你向 rea 要了我們 `ledger-x86_64-O1.o` 素材裡 `percent_change` 的函式檔案。Ghidra 12.1.4 回傳了虛擬碼，代理根據它寫出了這段 C：

```c
int percent_change(int before, int after) {
    if (before == 0) return 0;
    return (int)(((long)after - before) * 100 / before);
}
```

四個測試通過：`(100, 150)` 得到 50，`(200, 100)` 得到 -50，`(0, 5)` 得到 0，`(50, 100)` 得到 100。代理也把 `grade` 重建成四個 `if` 敘述，分別檢查 90、80、70 與 60。另外六個測試也通過。報告寫著「已驗證」。

那份報告一個問題都沒回答：

- 當 `(after - before) * 100` 放不進 32 位元時，原版會回傳什麼？
- 分數是 110 時，原版會回傳什麼？
- 重建版編譯出來，是不是跟原版一樣的 16 個位元組？
- 當兩個編譯後的函式持有相同的位元組時，它們的重定位是否指向相同的常數？
- 重建版來自哪一筆證據紀錄？代理讀的是指令清單，還是虛擬碼？
- 在一台沒有 C 編譯器的主機上，這份證明會得到什麼狀態？

本單元裡的每個目標，都是我們自己寫、自己編譯的程式。單元 32 的範圍與法律規則照樣適用。

```figure
re-36-prove-equal
```

## 證據怎麼說

`code/main.py` 裡的代理迴路透過 stdio 對 rea 6.5.0 發出了六次呼叫。記錄下來的那次執行是 `code/fixtures/runs/agent-run.json`。伺服器以協定版本 `2025-11-25` 回應了 `initialize`。其中三次呼叫回傳了 Evidence 紀錄：

| 步驟 | 工具 | 時間 | 證據 id |
|---|---|---|---|
| 2 | `analyze_function percent_change` | 6.31 s | `ev_e88b10dc0c6400e51bb6f7fdc3eaea8d2c97cc02463f0db3e6afeefc273197cd` |
| 3 | `analyze_function grade` | 0.02 s | `ev_67b6d3f992eaf49a2e16de084b6ebfdd9884e8c5c7f75e175b7bb20f4f748ce1` |
| 4 | `read_bytes 0x1000b4, 20` | 0.00 s | `ev_c26146cfedf4c1ee146d8ff00cfa9a5d3f5335bdd9c97ccf4e1af5f6ea3ed6bc` |

第一次呼叫負擔了 Ghidra 的匯入與自動分析。每筆紀錄都帶著 `confidence: "observed"`、`authority: "shipped-artifact"`，以及目的檔的 SHA-256：`9a4a8082ba5e285a732552981a6935e0c5255725664f380e37c44ebfb04d803f`。Ghidra 載入這個可重定位目的檔時把 `.text` 放在 `0x100000`，所以 `percent_change` 位於 `0x100000`，`grade` 位於 `0x100010`。

那個 `long` 就是從 `percent_change` 的虛擬碼來的：

```c
undefined1  [16] percent_change(int param_1,int param_2,ulong param_3)
{
  long lVar1;
  undefined1 auVar3 [16];
  if (param_1 != 0) {
    lVar1 = (long)((param_2 - param_1) * 100);
    auVar3._0_8_ = lVar1 / (long)param_1 & 0xffffffff;
    auVar3._8_8_ = lVar1 % (long)param_1 & 0xffffffff;
    return auVar3;
  }
  ...
}
```

反編譯器看到 `cltd` 與 `idivl` 同時寫入 `edx` 與 `eax`，於是把它建模成一個 16 位元組的回傳值，搭配 64 位元的除法。同一筆紀錄裡的指令清單說得更直白：

```
0x100000: TEST EDI, EDI
0x100002: JZ 0x0010000d
0x100004: SUB ESI, EDI
0x100006: IMUL EAX, ESI, 0x64
0x100009: CDQ
0x10000a: IDIV EDI
0x10000c: RET
0x10000d: XOR EAX, EAX
0x10000f: RET
```

每個運算都是 32 位元寬。`IMUL EAX, ESI, 0x64` 以 32 位元相乘，只留下低半部。`CDQ` 把 `eax` 做符號延伸到 `edx`，`IDIV EDI` 則用一個 32 位元的除數去除那對 64 位元的值。照著指令清單寫的重建版，就是以 `int` 計算的 `100 * (after - before) / before`。

`grade` 的紀錄也是同樣的形狀。虛擬碼指名了一張表 `*(uint *)(&DAT_001000b4 + (ulong)uVar2 * 4)`，以及一個由 `0x66666667` 組成、難以閱讀的預設運算式。指令清單把除以 10 表現成 `IMUL RAX, RAX, 0x66666667`、`SAR RCX, 0x22`、`SHR RAX, 0x3f`、`ADD ECX, EAX`。接著 `ADD ECX, -0x6`、`CMP ECX, 0x4` 與 `JA` 只留下十位數 6 到 10。比較之前的 `XOR EAX, EAX` 就是預設值 0。`LEA RCX, [0x1000b4]` 與 `MOV EAX, dword ptr [RCX + RAX*0x4]` 讀取一張有五個 4 位元組項目的表。

步驟 4 讀出了那 20 個位元組：`01000000 02000000 03000000 04000000 04000000`。這張表對十位數 6、7、8、9、10 分別是 `1, 2, 3, 4, 4`。那正是 `ledger.c` 裡的 `switch`，其中 `case 10` 與 `case 9` 共用值 4。

rea 自己的證據頁面裡的兩份證明，都是從指令清單和常數的 `read_bytes` 起步。DX-Ball 的第一份虛擬碼是沒有堆疊輸入的 `FUN_00406400(void)`，是指令檢視修正了它。先讀指令清單。引用紀錄 id，然後再寫 C。

## 寫出候選版本

資料夾 `code/fixtures/candidates/` 放了八份重建，每個檔案一個函式。其中四份照著指令清單寫，或編譯出相同的程式碼。另外四份看起來合理卻是錯的，或是錯得剛好會被一個手寫測試抓到。

| 檔案 | 原始碼 | 它做了什麼 |
|---|---|---|
| `percent_change_mul_first.c` | `100 * (after - before) / before` | 用 C 寫出的指令清單 |
| `percent_change_split.c` | `(after * 100 - before * 100) / before` | 文字不同，經 clang 摺疊後位元組相同 |
| `percent_change_wide.c` | `(int)(((long)after - before) * 100 / before)` | 虛擬碼的 `long`，在繞回之前就先除 |
| `percent_change_div_first.c` | `(after - before) / before * 100` | 先除，所以捨入不同 |
| `grade_switch.c` | 帶五個 case 的 `switch (score / 10)` | 原始的原始碼 |
| `grade_table.c` | `unsigned slot = score / 10 - 6; slot < 5 ? points[slot] : 0` | 用 C 寫出的指令清單 |
| `grade_thresholds.c` | `if (score >= 90) return 4; ...` | 最高那一級沒有上界 |
| `grade_case10_wrong.c` | `case 10: return 3;` | 表中有一個項目錯了 |

每個檔案都用素材的指令編譯：`clang -target x86_64-unknown-linux-gnu -O1 -fno-asynchronous-unwind-tables -c`。編譯好的目的檔跟原始碼一起提交，所以測試在沒有 clang 的主機上也能跑。

## 第一條腿：執行並比較

McKeeman 在 1998 年對差異測試的定義，需要「兩個以上可比較的系統」，餵進「機械化產生的測試案例」，並把結果不同、卡住或當機都視為候選的錯誤。他點出了最難的部分：「測試裡最醜陋的問題，是評估一次測試的結果。」（"The ugliest problem in testing is evaluating the result of a test."）在這裡，原版函式就是預言機（oracle）。我們不需要知道正確答案。我們需要的是：在一張觸及每種風險的網格上，原版與重建版沒有任何一處不一致。

### 設計網格

`code/main.py` 裡的 `input_grid()` 建出 92 格。對 `percent_change`，它取十個 `before` 值與七個 `after` 值的每一種組合：

```
before: 0, 1, -1, 3, -3, 7, 100, -100, 2147483647, -2147483648
after:  0, 5, -5, 105, 536870911, 2147483647, -2147483648
```

對 `grade`，它取 22 個分數：每個級距邊界的兩側、負數、0、110，以及兩個 `int` 極限值。`classify()` 替每一格加上標籤。溢位有 32 格，負值 17 格，邊界 14 格，一般 12 格，零值防護 7 格。負值截斷有 5 格，捨入 2 格，超出 switch 範圍 2 格，陷阱 1 格。

每一類的存在都只為了一個理由。零值防護格檢查 `TEST EDI, EDI` 那條分支。負值格檢查截斷除法：C 與 `idiv` 都往零捨入，所以 `-9 / 10` 是 0，`-10 / 10` 是 -1。捨入格檢查乘法發生在除法之前，所以 `(105 - 100) * 100 / 100` 是 5 而不是 0。溢位格讓 `(after - before) * 100` 超出 32 位元。唯一的陷阱格讓繞回後的乘積等於 `INT_MIN`，同時 `before` 等於 -1。

Yang、Chen、Eide 與 Regehr 打造了 Csmith，用來產生沒有未定義行為的程式。在未定義行為上出現的預言機不一致只是雜訊，永遠不算錯誤回報。有號溢位在 C 裡是未定義的。我們的預言機是一個行為固定的已編譯目的檔，所以溢位格屬於範圍之內。這裡的教訓是：要知道哪些格子以標準為依據，哪些以編譯出的位元組為依據。

### 驅動程式與陷阱

`code/driver.c` 從 stdin 每行讀一格，印出輸入、原版結果與重建版結果。`build_harness()` 以 `-Dpercent_change=cand_percent_change -Dgrade=cand_grade` 編譯候選版本，讓兩個版本以不同名稱連結進同一支程式。在 x86-64 Linux 主機上，原版就是素材目的檔本身。在其他任何主機上，原版是以原生方式編譯的 `ledger.c`，報告會記下 `original_kind: fixture-source`。

驅動程式用 `sigsetjmp` 與 `siglongjmp` 安裝一個 `SIGFPE` 處理常式。當 `before = -1` 且 `after = 536870911` 時，差值是 536870912，32 位元的乘積繞回成 -2147483648。在 x86-64 上，以這個被除數搭配除數 -1 執行 `idiv`，會引發除法錯誤例外。商放不進 32 位元（Intel SDM 第 2 卷，IDIV）。處理常式把它轉成記錄下來的值 `trap`。

在 AArch64 上，`sdiv` 沒有陷阱，對同樣的運算元會回傳 -2147483648。我們在一台 arm64 Mac 上的執行記錄到的正是如此。預言機取決於架構，而報告會說明跑的是哪一種。

### 結果

`prove_behaviour(PLAUSIBLE)` 建出 `long` 的重建版與門檻式的重建版。十個天真的案例都通過。網格在 28 格上失敗：

| 函式 | 輸入 | 類別 | 原版 | 重建版 |
|---|---|---|---|---|
| `percent_change` | 3, 2147483647 | 溢位 | -133 | -1431655899 |
| `percent_change` | 100, 2147483647 | 溢位 | -101 | 2147483547 |
| `percent_change` | 2147483647, 5 | 溢位 | 0 | -99 |
| `grade` | 110 | 超出 switch 範圍 | 0 | 4 |
| `grade` | 2147483647 | 超出 switch 範圍 | 0 | 4 |

`percent_change` 的 26 個失敗全部是 `|before| > 1` 的溢位格。當 `before` 等於 1 或 -1 時，64 位元的商截斷後剛好回到繞回後的值，所以那些格子是碰巧一致。門檻式的 `grade` 會失敗，是因為原版的 switch 沒有十位數 11 以上的 case，而 `110 / 10` 是 11。

`prove_behaviour(EQUAL)` 建出 `percent_change_mul_first.c` 與 `grade_switch.c`。全部 92 格都一致。`percent_change_div_first.c` 在四個天真案例中失敗了兩個，這正是手寫測試確實抓得到的那一種情況。

`oracle_disagreements()` 檢查的是第二件事。`percent_change_model()` 與 `grade_model()` 是指令清單的 Python 模型，用 `wrap32()` 處理 32 位元乘法，用 `idiv32()` 處理架構規則。報告在每一格上把模型與觀察到的原版做比較。零個不一致，代表模型與二進位檔在每一格上都一致。模型是推導出的證據，執行是觀察到的證據。報告把它們放在不同的欄位裡。

## 第二條腿：重新編譯並比較

網格上的行為是一條腿。第二條腿問的是：用相同的編譯器與旗標編譯重建版，會不會產生相同的位元組。DX-Ball 專案為它的輔助函式回報了「63 個相符的位元組」。TH04 專案回報了 2,139 個位元組的相符。兩者用的都是各自年代的編譯器。rea 本身做不到這件事。它的 `compare_functions` 對提供者的文字做逐行比對，並附上限制說明「Assembly is opaque provider text; relocation normalization is unavailable.」（組合語言是不透明的提供者文字；無法進行重定位正規化。）

### 讀取目的檔

`code/main.py` 裡的 `ElfObject` 用 `struct.unpack_from` 讀取一個 ELF64 可重定位目的檔。它檢查魔數、64 位元類別、小端序資料、`e_machine` 62 與 `e_type` 1。接著走訪區段標頭、字串表、`.symtab` 以及每個 `.rela` 區段。在素材裡，`percent_change` 從 `.text` 位移 0 開始，大小 16；`grade` 從 `0x10` 開始，大小 46。`total` 從 `0x40` 開始，大小 31；`grade_label` 從 `0x60` 開始，大小 63。

`percent_change` 的 16 個位元組是 `85 ff 74 09 29 fe 6b c6 64 99 f7 ff c3 31 c0 c3`。這個函式沒有重定位。`grade` 有一個：函式內位移 `0x26`，類型 `R_X86_64_PC32`，符號 `.rodata`，加數 `0x10`。它屬於位移 `0x23` 處那個 7 位元組的 `leaq`，該指令的最後四個位元組就是位移量欄位。

### 先遮蔽，再比較紀錄

在 RELA 目的檔裡，加數存在重定位紀錄中，欄位的四個位元組是零。候選的 `grade_switch.o` 在那裡也是零。單純的位元組比較會通過，即使兩個重定位指向不同的地方。`mask_relocations()` 還是會把兩邊的欄位都清零，這樣同一套方法也適用於 REL 目的檔與 Mach-O，因為它們的欄位裡帶著加數。

接著 `prove_bytes()` 依位移、類型與目標區段比較重定位紀錄。原版寫的是 `.rodata+0x10`，候選版寫的是 `.rodata-0x4`。加數不同，是因為候選目的檔在它的 switch 表前面沒有 `labels.rel` 表。加數不同代表位移不同，不代表函式不同。

### 讀出重定位指向的常數

對一個位在指令結尾的 PC 相對欄位，CPU 會加上下一道指令的位址，所以目標是符號加上加數再加 4。在原版裡那是 `.rodata+0x14`，在候選版裡是 `.rodata+0x0`。`read_table()` 在那裡讀出五個 4 位元組項目。兩邊都是 `1, 2, 3, 4, 4`。

「五個」這個數目來自指令清單：`CMP ECX, 0x4` 搭配 `JA` 允許索引 0 到 4，而 `[RCX + RAX*0x4]` 每個索引讀 4 個位元組。`code/main.py` 裡的 `CLAIMS` 記下了 `grade` 的這個形狀，並記下 `percent_change` 有零個重定位。

這一步之所以存在，是因為 TH08 專案記錄過的一個錯誤。它較早的比較方式「把目標位址重播進指令的重定位欄位，然後比較指令位元組，卻沒有檢查那個位址上的浮點字面值資料。因此原始碼的 `0.0` 可能在對上目標的 `128.0` 時顯示為完全相符。」修正時稽核了 1,548 個浮點字面值參照，又多更正了十二個。`grade_case10_wrong.c` 就是我們版本的那個錯誤。它的 46 個程式碼位元組與原版相同，重定位紀錄形狀相同，而它的表是 `1, 2, 3, 4, 3`。只有常數檢查會讓它失敗。

### 結果

| 候選版本 | 大小 | 遮蔽後的位元組 | 重定位紀錄 | 表 | 狀態 |
|---|---|---|---|---|---|
| `percent_change_mul_first` | 16 對 16 | 相同 | 無 | 無 | pass |
| `percent_change_split` | 16 對 16 | 相同 | 無 | 無 | pass |
| `percent_change_wide` | 16 對 26 | 大小不同 | 無 | 無 | fail |
| `percent_change_div_first` | 16 對 18 | 大小不同 | 無 | 無 | fail |
| `grade_switch` | 46 對 46 | 相同 | 形狀相同 | 兩邊都是 `1,2,3,4,4` | pass |
| `grade_table` | 46 對 46 | 相同 | 形狀相同 | 兩邊都是 `1,2,3,4,4` | pass |
| `grade_thresholds` | 46 對 39 | 大小不同 | 1 對 0 | 無 | fail |
| `grade_case10_wrong` | 46 對 46 | 相同 | 形狀相同 | `1,2,3,4,4` 對 `1,2,3,4,3` | fail |

有兩個結果值得再看一眼。`percent_change_split.c` 的原始碼文字不同，位元組卻完全相同，因為 clang 把有號溢位視為未定義，於是把 `after * 100 - before * 100` 摺疊成一次乘法。`grade_table.c` 也逐位元組相符，所以編譯器從陣列索引與從 `switch` 得到了同一張表。位元組相符證明的是：這個編譯器、搭配這些旗標，從候選版本產生了相同的程式碼。它不證明候選版本就是原始的原始碼文字。

大小是一種診斷，不是一種驗收。rea 的證據頁面記錄過一個長度正確、卻有 467 個位元組不同的 1,825 位元組候選版本。`wide` 重建版是 26 個位元組，因為 `movslq`、`imulq`、`cqto` 與 `idivq` 取代了 32 位元的形式。指令清單在任何編譯之前就已經告訴我們寬度了。

## 架在 rea 之上的代理迴路

rea 的 MCP 工具中有六十五個沒有對應的 CLI 指令，`verify_reconstruction` 就是其中之一。`code/main.py` 裡的 `McpStdioClient` 是能觸及它們的最小用戶端。它啟動 `npx -y rea-agents@6.5.0 mcp`，每行一個 JSON-RPC 請求寫進 stdin，並在一個執行緒上從 stdout 每行讀一個 JSON 物件。它先以協定版本 `2025-11-25` 送出 `initialize`，然後是 `notifications/initialized`，再來是 `tools/call`。每次呼叫的預設期限是 330 s，跟 rea 為 Ghidra 冷啟動所容許的時間一樣。

`agent_loop()` 發出六次呼叫，並記下每一次：

```json
{
  "step": 2,
  "tool": "analyze_function",
  "arguments": {"procedure": "percent_change"},
  "seconds": 6.31,
  "is_error": false,
  "evidence_id": "ev_e88b10dc0c6400e51bb6f7fdc3eaea8d2c97cc02463f0db3e6afeefc273197cd",
  "confidence": "observed",
  "authority": "shipped-artifact",
  "limitations": ["Resolved reference metadata identifies computed, indirect, external, call, jump, and data edges; unresolved targetless flows remain unknown, and function classifications distinguish thunks and externals.", "..."],
  "result_sha256": "..."
}
```

完整的 Evidence 紀錄以它們的 id 存放在同一個檔案裡。重建版所依據的虛擬碼與指令清單都是素材的一部分。`table_address()` 在 `grade` 的指令清單裡找到 `LEA` 的運算元，把它餵給 `read_bytes`。`open_binary`、`get_evidence_bundle` 與 `close_binary` 不回傳 Evidence 紀錄，以 null id 記錄。

當 `npx` 在路徑上、且 `GHIDRA_INSTALL_DIR` 指向一個目錄時，`run_agent(live=True)` 會驅動 rea。否則它會重播素材，並在 stderr 上說明這一點。測試又更進一步。`code/tests/fake_rea_server.py` 是一個替身伺服器，對每個 `tools/call` 回應同一工具、同一參數所記錄的那筆紀錄。每次跑測試，用戶端與迴路都會對著它執行，不需要安裝 rea、Ghidra 或 Java。

### rea 的驗證器能說什麼、不能說什麼

rea 的 `verify_reconstruction` 接收指向比較用 Evidence 的主張，並對每個主張回傳 pass、fail 或 unknown。它固定的限制說明寫著「Pass means every declared claim passed; it does not establish global implementation equivalence.」（Pass 代表每個宣告的主張都通過了；它並不確立整體實作上的等價。）關於某個函式的主張，比較的是來自 `compare_functions` 的提供者文字。行為上的主張，比較的是來自 `compare_process_captures` 的兩份記錄下來的行程擷取。當來源紀錄的呼叫涵蓋不完整時，關於呼叫的主張就是 `unknown`。rea 內部沒有任何東西會編譯重建的函式，或在你的輸入網格上執行它。本單元的兩條腿，正是 rea 留給你的那部分。

rea 的義務帳本預期一份證明紀錄帶有 `predicate_type: "rea.reconstruction-proof"`、`operation: "verify_reconstruction_obligations"`、`confidence: "observed"`，以及 `normalized_result.passed === true`。沒有任何公開的 rea 工具會產出這種紀錄。`code/main.py` 裡的 `build_proof()` 負責產出它：

```json
{
  "predicate_type": "rea.reconstruction-proof",
  "operation": "verify_reconstruction_obligations",
  "confidence": "observed",
  "authority": "controlled-replay",
  "normalized_result": {
    "passed": true,
    "status": "pass",
    "claims": [
      {"claim_id": "percent_change.behaviour", "kind": "behavioral", "status": "pass", "evidence_ids": ["ev_e88b10dc..."]},
      {"claim_id": "grade.behaviour", "kind": "behavioral", "status": "pass", "evidence_ids": ["ev_67b6d3f9..."]},
      {"claim_id": "percent_change.bytes", "kind": "structural-function", "status": "pass", "evidence_ids": ["ev_e88b10dc..."]},
      {"claim_id": "grade.bytes", "kind": "structural-function", "status": "pass", "evidence_ids": ["ev_67b6d3f9..."]},
      {"claim_id": "grade.referenced-constants", "kind": "structural-function", "status": "pass", "evidence_ids": ["ev_67b6d3f9..."]}
    ]
  },
  "evidence_links": ["ev_e88b10dc...", "ev_67b6d3f9..."],
  "evidence_id": "ev_..."
}
```

id 是 `ev_` 加上不含 id 的紀錄的 SHA-256，以鍵排序後的緊湊 JSON 計算。`aggregate()` 是失敗即關閉的：`fail` 優先，其次是 `unknown`，而空的主張清單是 `unknown`。在沒有 C 編譯器的主機上，兩個行為主張是 `unknown`，所以即使兩個位元組主張都通過，紀錄還是寫 `unknown`。`authority` 是 `controlled-replay`，因為這份證明來自我們自己的測試框架，而不是光靠目的檔本身。

## 研究怎麼說

Liu、Raff 與 Micinski 在 2026 年以九種設定量測了八個反編譯系統。通過基準所含每一個測試的候選版本，在模糊測試的輸入上仍然會分歧。整體比率是 4.9%，其中一個系統高達 13%。在 300 個 GitHub 函式庫函式與 287 個以 CVE 為基礎的函式上，最強的精修模型把 Ghidra 的建置成功率從 75% 拉到 90%。在同一批函式上，行為相符率卻從 74% 掉到 62%。他們把原因追溯到憑空捏造的欄位、型別、被呼叫者與防護條件，這些東西取代了傳統反編譯器會留下的、看得見的未知。

我們的 `percent_change_wide.c` 就是那種捏造出來的型別。虛擬碼給了一個 `long`，重建版保留了它，結果可以編譯、通過了十個測試，卻在 26 個溢位格上失敗。門檻式的 grade 重建版則是一個捏造出來的防護條件。在 LLM4Decompile 的指標下，兩者都會被算成可重新執行；該指標會重新編譯輸出，並執行基準的斷言。Ghidra 自己的虛擬 C 在 HumanEval-Decompile 上通過了 20.12% 的斷言。

DecompileBench 量測了來自 130 個真實程式的 23,400 個函式。它發現 LLM 方法在功能正確性上比工業級反編譯器低 52.2%，但可理解性分數較高。

這個領域使用的三種證明，正是你可以建出的三條腿。Phoenix 與 DREAM 重新編譯輸出，並執行原始程式的測試。McKeeman 與 Csmith 對原版跑產生出來的輸入，並把輸入限制在已定義行為之內。Ramos 與 Engler 用有界的符號執行檢查兩個 C 函式，在一定的輸入大小以內，證明所有已探索路徑上的相等。本單元建出前兩條。當網格小到不足以信任時，第三條就是單元 35 證據帳本裡的練習實驗。

## 動手實作

執行只用標準函式庫的測試框架：

```bash
cd phases/13-tools-and-protocols/36-rebuild-and-prove-equal
python3 code/main.py
npx tsx code/main.ts
```

如果 clang 在路徑上，示範會編譯兩組候選版本，並各自跑 92 格。它重新編譯八個候選版本、重播代理的執行，並產出證明紀錄。沒有 clang 時，它讀取已提交的目的檔，並把行為主張回報為 `unknown`。

在 arm64 Mac 上預期的形狀：

```json
{
  "host": "aarch64 Darwin",
  "originalKind": "fixture-source",
  "gridCells": 92,
  "plausible": {"naivePassed": true, "gridMismatches": 28, "oracleDisagreements": 0},
  "equal": {"naivePassed": true, "gridMismatches": 0, "oracleDisagreements": 0},
  "legTwo": {
    "percent_change_mul_first": {"status": "pass", "reasons": []},
    "percent_change_wide": {"status": "fail", "reasons": ["size 16 vs 26 bytes"]},
    "grade_case10_wrong": {"status": "fail", "reasons": ["referenced constants differ: [1, 2, 3, 4, 4] vs [1, 2, 3, 4, 3]"]}
  },
  "agentRun": {"mode": "replayed fixture", "server": {"name": "rea", "version": "6.5.0", "protocolVersion": "2025-11-25"}},
  "proof": {"status": "pass", "evidence_id": "ev_..."}
}
```

依這個順序閱讀 `code/main.py`：

1. `wrap32()`、`c_div()`、`idiv32()` 以及兩個 `*_model()` 函式，承載了指令清單的整數語意。
2. `input_grid()` 與 `classify()` 建出那 92 格並加上標籤。
3. `build_harness()` 與 `execute()` 把原版、改名後的候選版本與 `driver.c` 編譯成一支程式，然後執行各格。
4. `prove_behaviour()` 回傳第一條腿的報告，包含不相符之處與模型的不一致。
5. `ElfObject` 讀取標頭、符號與 `.rela` 紀錄。`mask_relocations()` 與 `read_table()` 為比較做準備。
6. `prove_bytes()` 回傳第二條腿的報告，包含大小、遮蔽的範圍、重定位形狀與表。
7. `McpStdioClient` 與 `agent_loop()` 驅動 rea 並記下每一步。
8. `build_proof()` 與 `aggregate()` 產出失敗即關閉的紀錄。

## 框架應用

要證明一個新函式相等，重複這些步驟：

1. 取得該函式的 `analyze_function`，並記下證據 id。先讀指令清單，再讀虛擬碼。
2. 依指令清單的運算寬度寫出候選版本。保留原版的函式名稱。
3. 列出指令清單裡的每個乘、加、減與除。加入會在各自寬度上讓它們繞回的網格輸入。
4. 加入指令清單裡每個比較常數的兩側。對 `grade` 來說，那是減法之後的 6 與 4。
5. 加入每個在目標上可能觸發陷阱的除數，並記下網格是在哪種架構上跑的。
6. 跑兩條腿，先讀原因，再看狀態。
7. 把證明紀錄放在候選版本旁邊。它的 `evidence_links` 會告訴讀者這個主張依據的是哪些紀錄。

任何一次編譯器更新之後，兩條腿都要重跑。位元組相符，是關於某一個編譯器搭配某一組旗標的陳述。

## 互動實驗

### 實驗 A：模型與執行

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/36-rebuild-and-prove-equal/code
python3 -q
```

執行：

```python
from main import *
percent_change_model(3, INT_MAX)
percent_change_model(-1, 536870911, "x86_64")
percent_change_model(-1, 536870911, "aarch64")
report = prove_behaviour(PLAUSIBLE)
report.naive_passed, len(report.mismatches), report.mismatches[0]
```

第一次呼叫得到 -133，也就是繞回後的乘積除以 3。第二次得到 `'trap'`，第三次得到 -2147483648。報告顯示十個天真案例通過、28 個網格格子失敗。把 `report.oracle_disagreements` 跟空清單比較。

### 實驗 B：讀取目的檔

```python
obj = ElfObject(ORIGINAL_OBJECT)
grade = obj.function("grade")
grade.size, grade.data[0x26:0x2a].hex(), grade.relocations
read_table(obj, grade.relocations[0], 5, 4)
```

欄位位元組是 `00000000`。重定位指名 `.rodata`，加數為 `0x10`，而表讀出來是 `[1, 2, 3, 4, 4]`。

### 實驗 C：弄壞一個常數

```python
report = prove_bytes("grade", CANDIDATES / "grade_case10_wrong.o")
report.masked_equal, report.relocations_match, report.tables_equal, report.reasons()
```

位元組相符，紀錄相符，表卻不相符。現在編輯 `grade_case10_wrong.c`，讓 `case 10` 再次回傳 4，用素材的指令重新編譯，看著狀態變成 `pass`。

### 實驗 D：驅動 rea

裝好 rea 6.5.0 與 Ghidra 12.1.4 之後：

```bash
GHIDRA_INSTALL_DIR=/opt/homebrew/Cellar/ghidra/12.1.4/libexec \
JAVA_HOME=/opt/homebrew/opt/openjdk@21 \
python3 code/main.py --live
GHIDRA_INSTALL_DIR=/opt/homebrew/Cellar/ghidra/12.1.4/libexec \
JAVA_HOME=/opt/homebrew/opt/openjdk@21 \
npx tsx code/main.ts --live
```

第一次 `analyze_function` 會花上幾秒，因為 Ghidra 正在匯入目的檔。把新的證據 id 跟已提交的那次執行比較。在相同分析設定下的相同位元組，會得到相同的 id，因為 id 是一個不含檔案路徑的內容雜湊。

## 練習實驗

把兩條腿延伸到同一個目的檔裡的 `total` 與 `grade_label`。

要求：

- 對 `total`，輸入是一個陣列與一個計數。建出計數為 0、計數為負、只有一個元素，以及總和會在 32 位元繞回的格子。
- 對 `grade_label`，這個函式會內聯呼叫 `grade` 並讀取 `labels.rel`；那是一張有五個相對字串位移的表，在 `.rela.rodata` 裡有它們自己的重定位。
- 為 `grade_label` 加一筆 `CLAIMS` 項目，帶兩個重定位與一張五個 4 位元組項目的表，並比較這些項目所指向的字串。
- 記下模型與執行在哪些格子上不一致（如果有的話），並從指令清單解釋每一個。
- 在證明紀錄裡為每個函式的每條腿各加一個主張，並讓彙總維持失敗即關閉。

成功代表證明紀錄列出四個函式、每個主張都帶著證據 id，而且當某個標籤字串不同時 `grade_label` 會失敗。

## 評分實驗

關於本單元素材的五個問題。用你建好的程式碼找出每個答案，然後寫進 `code/lab_answers.json`。數字寫成數字，或寫成 `"0x40"` 這樣的十六進位字串；清單寫成 JSON 清單。

1. `t1`：在 x86_64 上的 percent_change_model(3, 105)。
2. `t2`：在 x86_64 上的 percent_change_model(0, 5)。
3. `t3`：grade_model(100)。
4. `t4`：input_grid() 裡的格子數。
5. `t5`：x86_64 模型會觸發陷阱的網格格子數。

檢查你的答案：

```bash
cd phases/13-tools-and-protocols/36-rebuild-and-prove-equal
python3 code/lab.py
npx tsx code/lab.ts
```

檢查器以已提交的素材為準，從 `code/main.py` 算出每個預期值。它為每個任務印出 `PASS`、`FAIL` 或 `TODO` 以及一個分數，只有五題全部通過時才以 0 結束。`python3 code/lab.py my-answers.json` 可以檢查另一個檔案。`code/tests/test_lab.py` 證明檢查器會接受正確答案、拒絕錯誤答案。

### 看它實際運作

[Inside a Decompiler](https://aiengineeringfromscratch.com/inside-a-decompiler) 這台機器最後產出虛擬碼，並把它歸檔為推斷所得：那個頁面並沒有證明它。本單元就是把那個主張變成一個經過檢查的主張的那一步。

## 產出技能

本單元產出 `outputs/skill-rebuild-and-prove-equal.md`。用它把函式證據與一份候選重建，變成一份兩條腿的證明與一筆證明紀錄。這個技能要求先讀指令清單再讀虛擬碼、一張涵蓋每種風險類別的網格、重定位遮蔽加上常數檢查，以及一個失敗即關閉的彙總。

## 驗證成果

執行示範與測試套件：

```bash
cd phases/13-tools-and-protocols/36-rebuild-and-prove-equal
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

這 35 個測試證明：

- `c_div()` 往零截斷，`wrap32()` 遵循二補數
- 模型對 `(3, INT_MAX)` 給出 -133，對陷阱格在 x86-64 上給出 `trap`，在 AArch64 上給出 -2147483648
- 網格有 92 格且涵蓋每種風險類別，而天真案例避開了每一種困難類別
- ELF 讀取器在記錄的位移與大小上找到四個函式
- `percent_change` 是 16 個位元組、沒有重定位，`grade` 在 `0x26` 有一個 `R_X86_64_PC32`
- 重定位欄位的位元組是零，在這個 RELA 目的檔裡遮蔽不會改變任何東西
- 八個已提交的候選版本全都達到預期的狀態，並附上記錄的原因
- `grade_case10_wrong` 通過遮蔽後的位元組比較，只在常數檢查上失敗
- 記錄下來的第一條腿執行顯示十個天真案例通過、28 個不相符，以及零個模型不一致
- 有編譯器時，兩組都會重建並重跑，得到相同的結果
- 代理的執行依 SHA-256 鎖定已提交的目的檔、依序進行，每個 Evidence 步驟都帶著 `ev_` id
- `read_bytes` 的紀錄等於 ELF 讀取器找到的那張表
- 用戶端驅動假伺服器，並記錄到與真實執行相同的證據 id
- 伺服器回傳的錯誤結果會進入執行紀錄
- `aggregate()` 是失敗即關閉的，而證明 id 可以從它的內容重新算出

## 生產環境的失敗模式

| 失敗 | 薄弱的報告怎麼說 | 測試框架必須證明什麼 |
|---|---|---|
| 重建版保留了反編譯器的 `long` | 「十個測試都通過」 | 有 26 個溢位格與原版不同 |
| 用門檻取代 switch | 「每個成績級距都通過」 | 在原版裡，110 以上會回傳 0 |
| 先除後乘 | 「公式在代數上相等」 | 捨入格不同，天真案例失敗 |
| 跳過陷阱格 | 「沒有當機」 | x86-64 引發 `#DE`，AArch64 回傳 `INT_MIN`，報告指名主機 |
| 位元組比較沒有遮蔽 | 「位元組相同」 | 重定位紀錄指名了不同的位移 |
| 遮蔽了卻沒讀常數 | 「遮蔽後位元組相同」 | `1,2,3,4,3` 與 `1,2,3,4,4` 不同 |
| 把大小當成驗收 | 「長度相同」 | 相同長度之內有不同的位元組 |
| 不同的編譯器或旗標 | 「位元組不同，重建錯了」 | 同樣的原始碼產生不同的位元組，所以比較無效 |
| 把模型當成觀察 | 「模型一致」 | 執行是觀察到的，模型是推導出的，不一致之處都列出來 |
| 主張沒有證據 id | 「已驗證」 | 每個主張都連結到所涵蓋函式的一筆 `ev_` 紀錄 |
| CI 主機上沒有編譯器 | 「已通過」 | 行為主張是 `unknown`，彙總也是 `unknown` |
| 把虛擬碼當成原始碼讀 | 「反編譯器說是 long」 | 指令清單顯示 `IMUL EAX`、`CDQ`、`IDIV EDI` |

## 維運準則

依照指令清單寫出重建版，並指名它來自哪一筆紀錄。在一張讓每個中間值繞回、跨過每個比較常數的網格上，拿它跟原版對跑。用原本的旗標重新編譯它，遮蔽重定位欄位，比較紀錄，並讀出紀錄所指向的常數。記下每個主張與它的證據 id，讓未經驗證的主張維持未知。

## 延伸閱讀

- [McKeeman，Differential Testing for Software，Digital Technical Journal 10(1)，1998](https://www.cs.tufts.edu/comp/150FP/archive/bill-mckeeman/DifferentailTesting.pdf)
- [Yang、Chen、Eide、Regehr，Finding and Understanding Bugs in C Compilers，PLDI 2011](https://doi.org/10.1145/1993498.1993532)
- [Ramos、Engler，Practical, Low-Effort Equivalence Verification of Real Code，CAV 2011](https://doi.org/10.1007/978-3-642-22110-1_55)
- [Schwartz、Lee、Woo、Brumley，Native x86 Decompilation Using Semantics-Preserving Structural Analysis，USENIX Security 2013](https://www.usenix.org/conference/usenixsecurity13/technical-sessions/presentation/schwartz)
- [Liu、Raff、Micinski，When LLM Decompilers Recompile More and Preserve Less，arXiv 2609.05370，2026](https://arxiv.org/abs/2609.05370)
- [Gao 等人，DecompileBench，Findings of ACL 2025](https://aclanthology.org/2025.findings-acl.1194/)
- [Tan 等人，LLM4Decompile，arXiv 2403.05286，2024](https://arxiv.org/abs/2403.05286)
- [System V gABI，第 4 章，Relocation](https://www.sco.com/developers/gabi/latest/ch4.reloc.html)
- [x86-64 psABI 儲存庫，重定位類型](https://gitlab.com/x86-psABIs/x86-64-ABI)
- [Intel 64 and IA-32 Architectures Software Developer's Manual，第 2 卷，IDIV](https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html)
- [Arm Architecture Reference Manual for A-profile，DDI 0487，SDIV](https://developer.arm.com/documentation/ddi0487/latest)
- [rea 6.5.0 MCP 契約](https://github.com/morluto/rea/blob/rea-agents-6.5.0/docs/mcp-contracts.md)
- [rea 6.5.0 重建義務帳本](https://github.com/morluto/rea/blob/rea-agents-6.5.0/docs/reconstruction-obligation-ledgers.md)
