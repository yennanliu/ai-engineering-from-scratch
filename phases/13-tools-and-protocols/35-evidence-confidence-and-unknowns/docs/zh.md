# 二進位分析中的證據、信心程度與未知

> 關於一個已編譯程式的發現，是一筆紀錄：它帶有一個雜湊、一個信心程度、一個權威來源，以及一份它無法證明之事的清單。

**類型：** 實作
**程式語言：** Python, C, TypeScript
**先修單元：** 階段 13 · 32（從零認識 ELF）、階段 13 · 33（反組譯與控制流程）、階段 13 · 34（提升到虛擬碼）
**時間：** 約 105 分鐘

## 學習目標

- 以 rea 的 `Evidence` 為範本，打造一種證據紀錄，帶有 observed、derived 與 inferred 三種信心程度。
- 計算以內容雜湊為準的 id，讓檔案搬到另一個資料夾時 id 保持不變。
- 把每個提供者無法呈現的東西記錄成限制，讓它們跟著紀錄一起走。
- 在有一次觀察到的函式執行支持之前，拒絕陳述任何結果。
- 把殘留的未知保存成以雜湊鏈串起來、帶修訂版本的紀錄。
- 以精確的鍵快取提供者的回答，並拒絕過期的重播。

## 問題所在

你問一個代理，`ledger-x86_64-O1.o` 裡的 `grade` 對分數 55 會回傳什麼。代理呼叫 rea，讀了 Ghidra 的虛擬碼，回答 0。一位審查者問代理怎麼知道的。代理手上只有一段 Ghidra 印出來的文字。對於預設路徑，那段文字寫著 `uVar1 = -(param_1 >> 0x1f) ^ (uint)((ulong)((long)param_1 * 0x66666667) >> 0x3f);`。而那個位置的位元組說的是 `xor eax, eax`。

這個運算式和這條指令對每一個輸入都產生 0。代理並不知道這一點。它相信這段文字，只因為那是工具產生的。一份 2026 年的研究讓三個代理執行 24 個逆向工程任務（[NDSS BAR 2026](https://www.ndss-symposium.org/wp-content/uploads/bar2026-58.pdf)）。它歸納出四種反覆出現的弱點：訓練偏差、過度信任觀察結果、脈絡限制，以及固守計畫。另一份 2026 年的研究在二進位檔裡植入文字，發現模型在 40 個案例中有 35 個提出了被植入的不安全動作（[arXiv 2607.12507](https://arxiv.org/abs/2607.12507)）。

rea 6.5.0 給了代理一套描述這件事的詞彙。每一次成功的工具呼叫都會產生一筆 `Evidence` 紀錄，帶有值為 `observed`、`derived` 或 `inferred` 的 `confidence`、一個 `authority`，以及一份 `limitations` 清單。隨附的技能告訴代理：「每一個結論都必須區分觀察、推論與未知。引用 Evidence ID，保留限制與不完整的涵蓋範圍，而且絕不暗示靜態分析觀察到了執行。」

有三件事 rea 留給你處理。它的快照快取的是精確的查詢結果，而不是分析。它的驗證在某個比較維度沒有改變時就判定主張通過，而它自己的註解說這樣的通過「並不建立全域的實作等價性」。它的義務帳本只從 JavaScript 與受管理的圖中取得候選項目，所以原生函式永遠無法透過它到達 `verified`。

這一課用純 Python 打造缺少的那一塊。你要寫一本帳本，把關於夾具的每一項事實都存成一筆帶內容雜湊的紀錄。你要對 `percent_change` 與 `grade` 做出預測，標記為 inferred，再拿你自己編譯的測試程式的執行結果來檢查。你要匯入兩筆真實的 rea 紀錄以及它們所來自的快照，而你的帳本會重新算出 rea 寫下的每一個雜湊。

```figure
re-evidence-ledger
```

## 信心程度三個詞，權威來源五個詞

`confidence` 是一個有三個值的列舉，絕不是數字。`authority` 有五個值。當產生者什麼都沒說時，rea 使用 `shipped-artifact` 搭配 `observed`。

| 值 | 在夾具上的意義 | 本課中的紀錄 |
|---|---|---|
| `observed` | 從位元組或從一次執行讀到的事實 | ELF 讀取器對區段與符號的讀取、兩筆 Ghidra 紀錄、17 次主機執行 |
| `derived` | 從已觀察紀錄計算出來的事實 | switch 表格模型、除法模型、每一次未知的變更 |
| `inferred` | 尚未有任何觀察陳述過的預期 | 18 個預測 |
| `shipped-artifact` | 來源是磁碟上的檔案 | 每一次對 `ledger-x86_64-O1.o` 的讀取 |
| `controlled-replay` | 由你控制的一次執行產生了這項事實 | `harness.c` 的主機執行 |
| `analyst-inference` | 你自己的判斷 | 預測與未知的變更 |
| `historical-reference` | 較舊的原始碼樹或文件 | 本課沒有 |
| `external-service` | 檔案與主機之外的某個服務 | 本課沒有 |

有兩種混淆最浪費時間。第一種把虛擬碼當成對行為的觀察。它其實是對 Ghidra 印出了什麼的觀察。第二種把空清單當成不存在的證明。rea 的設計說明講得很嚴格：「缺少涵蓋就是未知，不是不存在。」`code/main.py` 裡的帳本把這兩條規則都寫了進去。

## 紀錄本身

一筆紀錄恰好有十六個欄位，rea 6.5.0 會拒絕任何其他欄位。`code/main.py` 保留了和 rea 相同的名稱，所以任何一邊的紀錄都能在另一邊通過驗證。第十六個欄位 `relationship_coverage` 說明呼叫者或被呼叫者清單有多完整。它的值是 `complete`、`partial` 或 `unknown`，當該操作不回報任何呼叫關係時則為 `null`。

| 欄位 | 存放什麼 |
| --- | --- |
| `evidence_id` | `ev_` 加上 64 個十六進位數字，是內容的雜湊 |
| `subject` | `name`、`digest.sha256`、`format`、`architecture`、`local_path`，或 `null` |
| `provider` | `id`、`name`、`version` 或 `null` |
| `analysis_profile` | 提供者的設定與其摘要值，或 `null`，一定存在 |
| `predicate_type` | 一個標籤，預設為 `rea.analysis` |
| `operation`、`parameters` | 工具與其輸入 |
| `raw_result`、`normalized_result` | 提供者的輸出與正規化後的結果 |
| `confidence`、`authority` | 上面那些列舉 |
| `environment` | `id`、`platform`、`architecture`、`isolation`，或 `null` |
| `limitations` | 平鋪直敘的句子 |
| `relationship_coverage` | `status` 為 `complete`、`partial` 或 `unknown`，附帶診斷資訊，或 `null` |
| `locations` | `address`、`address-range`、`artifact-path`、`file-offset`、`file-offset-range` |
| `evidence_links` | 這筆紀錄所依據的 `ev_` id |

這是 rea 替 `grade` 寫下的真實紀錄，只保留了這裡重要的欄位。完整檔案是 `code/fixtures/rea-evidence-grade.json`，共 37,573 個位元組。

```json
{
  "evidence_id": "ev_67b6d3f992eaf49a2e16de084b6ebfdd9884e8c5c7f75e175b7bb20f4f748ce1",
  "subject": {
    "name": "ledger-x86_64-O1.o",
    "digest": { "sha256": "9a4a8082ba5e285a732552981a6935e0c5255725664f380e37c44ebfb04d803f" },
    "format": "elf",
    "architecture": "x86_64",
    "local_path": "/private/tmp/aiefs-re/phases/13-tools-and-protocols/35-evidence-confidence-and-unknowns/code/fixtures/ledger-x86_64-O1.o"
  },
  "provider": { "id": "ghidra", "name": "Ghidra", "version": "12.1.4" },
  "analysis_profile": {
    "provider": { "id": "ghidra", "name": "Ghidra", "version": "12.1.4" },
    "parameters": { "jump_table_evidence": "typed-case-default-blocks-v1", "import_mode": "ephemeral-source-immutable" },
    "digest": "9c7f6b24be69294e61da046e4583e3856cb9e40433b149c1bf8bb534d2fe03ef"
  },
  "operation": "analyze_function",
  "parameters": { "procedure": "grade" },
  "confidence": "observed",
  "authority": "shipped-artifact",
  "environment": null,
  "limitations": [
    "Default-space addresses use lowercase 0x-prefixed hexadecimal; other address spaces use <percent-encoded-space>:0x<hex>.",
    "Resolved reference metadata identifies computed, indirect, external, call, jump, and data edges; unresolved targetless flows remain unknown, and function classifications distinguish thunks and externals."
  ],
  "relationship_coverage": {
    "status": "complete",
    "diagnostics": [
      "Only resolved Ghidra call references are returned; unresolved computed or indirect calls remain unknown, while function classifications distinguish thunks and externals."
    ]
  },
  "locations": [],
  "evidence_links": []
}
```

設定檔真正的 `parameters` 物件有 25 個鍵。真正的 `limitations` 清單有十個句子。把它們留著。限制是內容的一部分，所以刪掉一條就會改變 id，你的帳本接著就會拒絕這筆紀錄。

注意這筆紀錄沒有說什麼。`environment` 是 `null`，因為 Ghidra 讀了一個檔案，什麼都沒有執行。`locations` 是空的，因為這個操作把位址放在 `normalized_result` 裡回報。`relationship_coverage` 的狀態是 `complete`。它的診斷資訊說只回傳已解析的 Ghidra 呼叫參照，而未解析的計算式或間接呼叫仍屬未知。所以呼叫者與被呼叫者清單只對已解析的呼叫是完整的。

## Id 是內容的雜湊，路徑不在其中

rea 把 `evidence_id` 算成 `ev_` 加上對紀錄某個投影的 RFC 8785 正規 JSON 所取的 SHA-256。這個投影保留主體的 `digest`、`format` 與 `architecture`，丟掉 `name` 與 `local_path`。當 `relationship_coverage` 的值為 `null` 時也會丟掉它，因此沒有呼叫關係的紀錄，其 id 與這個欄位出現之前相同。其他一切，包括 `raw_result` 與每一條限制，都會被雜湊。

RFC 8785 會排序物件的鍵、移除空白，並固定數字與字串的形式。對於數字都是整數的紀錄，Python 標準函式庫會產生相同的位元組：

```python
def canonical_json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
```

`code/main.py` 在雜湊之前會拒絕浮點數，因為 RFC 8785 和 Python 印出某些浮點數的方式不同。兩筆 rea 紀錄與快照都不含浮點數，所以這套做法重現了 rea 的每一個雜湊：

| rea 的值 | 由 `code/main.py` 重新計算 |
|---|---|
| `grade` 的 `ev_67b6d3f992eaf49a…` | 相等 |
| `percent_change` 的 `ev_e88b10dc0c6400e5…` | 相等 |
| 對 `{provider, parameters}` 取的設定檔摘要 `9c7f6b24be69294e…` | 相等 |
| `grade` 快照項目的 `query_26122aebe9d8abae…` | 相等 |
| `percent_change` 項目的 `query_0f95ef38038d3666…` | 相等 |

為什麼要排除路徑？對相同位元組所做的相同觀察，在任何機器、任何資料夾都會得到相同的 id。上面列表裡的 `local_path` 指的是某台 Mac 上的資料夾。當你把夾具複製到 `/home/you/re` 時，id 不會改變。`rebind_subject_path()` 讓你用新路徑呈現一筆紀錄。當 `sha256`、`format` 或 `architecture` 不同時，它會拒絕。rea 6.5.0 在替新路徑上的目標重播快照紀錄時，也用 `rebindEvidenceToTargetPath` 做同樣的事。

`validate_evidence()` 會重新計算 id，遇到不符時用 rea 的那句話拒絕："Evidence semantic identifier does not match its record"。它也會拒絕 `analysis_profile.provider` 與 `provider` 不同的紀錄。測試 `test_tampered_id_and_mismatched_profile_are_rejected` 會修改真實 `grade` 紀錄裡的一行虛擬碼，然後看著帳本拒絕它。

## 自己觀察目的檔

在任何提供者之前，帳本先讀檔案。`observe_object()` 用 `struct.unpack_from` 解析 ELF64 的區段標頭、`.symtab`、`.strtab` 與 `.rela.text`。它寫下一筆 `inspect_object` 紀錄，並為每個函式符號各寫一筆 `read_function_bytes` 紀錄。五筆全都是 `observed`，權威來源為 `shipped-artifact`，因為來源是磁碟上的檔案。

| 紀錄 | 內容 | Id |
|---|---|---|
| `inspect_object` | 五個區段及其偏移、大小與雜湊，四個函式，三筆重定位 | `ev_645e0a145f28bd5c…` |
| `read_function_bytes percent_change` | 位於 `.text+0x00` 的 16 個位元組 | `ev_2572a7d254ad15cb…` |
| `read_function_bytes grade` | 位於 `.text+0x10` 的 46 個位元組，SHA-256 為 `ffcb75c2a7bb1104…` | `ev_a467c2427bfc0c56…` |
| `read_function_bytes total` | 位於 `.text+0x40` 的 31 個位元組 | `ev_b1e845cea2543073…` |
| `read_function_bytes grade_label` | 位於 `.text+0x60` 的 63 個位元組 | `ev_c50041be26e6b7f4…` |

`llvm-objdump -t` 的結果一致：`grade` 位於 `0000000000000010`，大小為 `2e`。`.rela.text` 裡的三筆重定位都是針對 `.rodata` 的 `R_X86_64_PC32`，偏移為 `0x36`、`0x84` 與 `0x93`，加數為 `0x10`、`0x24` 與 `-0x4`。每筆紀錄都帶有一個 `file-offset-range` 位置與一條限制："Section bytes are read from the file on disk. The reader applies no relocation and runs no code."

第 32 課完整地打造了這個讀取器。這裡它只有 60 行，因為這一課關心的是你對這次讀取記錄了什麼。

## 推導出表格，並說明那是推導出來的

`grade` 的 46 個位元組裡，有四個第 33 課解碼過的模式：

| 位元組 | 指令 | 在 `grade` 中的偏移 |
|---|---|---|
| `48 69 c0 67 66 66 66` | `imul rax, rax, 0x66666667` | 3 |
| `48 c1 f9 22` | `sar rcx, 34` | 13 |
| `83 c1 fa` | `add ecx, -6` | 23 |
| `83 f9 04 77 0c` | `cmp ecx, 4` 接著 `ja` | 28 |

乘以 `0x66666667` 再位移 34，就是有號的除以 10。檔案裡並沒有 10。`derive_grade_model()` 把這件事寫成一條限制："The divisor 10 is a derivation from the multiplier 0x66666667 and the shift 34. The file holds no 10."

`add ecx, -6` 把第一個 case 設為 6。`cmp ecx, 4` 搭配無號跳躍，允許 6 到 10 這五個 case。

位於 `.text+0x33` 的 `lea` 帶有加數為 `0x10` 的重定位。PC32 重定位是從 4 位元組位移的結尾起算，所以表格從 `.rodata+0x14` 開始。那裡的五個小端序字讀出來是 `1, 2, 3, 4, 4`。`ledger.c` 裡的 switch 對 60 到 69 回傳 1，七十幾分回傳 2，八十幾分回傳 3，90 到 100 回傳 4。編譯器把這個 switch 變成了一張回傳值查找表。

產生的紀錄 `ev_605106bff2d9998f…` 的 `confidence` 是 `derived`，它的 `evidence_links` 指出了它所依據的兩筆已觀察紀錄。把位元組紀錄從帳本移除，這筆推導紀錄就會有一個懸空的連結。當你關掉 `ev_a467c242…` 時，上面的圖就會呈現那個狀態。

現在和 Ghidra 比較。它對同樣這些位元組產生的虛擬碼：

```c
uint grade(int param_1)
{
  uint uVar1;
  uint uVar2;

  uVar2 = param_1 / 10 - 6;
  uVar1 = -(param_1 >> 0x1f) ^ (uint)((ulong)((long)param_1 * 0x66666667) >> 0x3f);
  if (uVar2 < 5) {
    uVar1 = *(uint *)(&DAT_001000b4 + (ulong)uVar2 * 4);
  }
  return uVar1;
}
```

Ghidra 套用了重定位，並把表格命名為 `DAT_001000b4`，在它把 `.text` 放到 `0x100000` 之後，這就是 `.rodata+0x14`。它還原了除以 10 以及五個 case。對於預設值，它印出一個永遠是 0、卻從來沒說出 0 的運算式。`native_value_flow` 裡的 p-code 把那些運算標記為 `is_dead: true`。這筆紀錄忠實地觀察了 Ghidra。你從中讀出的意義是推導出來的，而你預期一次執行會得到的值則是推論出來的。

`percent_change` 的紀錄呈現了另一種失敗。Ghidra 的簽章寫著 `undefined1 [16] percent_change(int param_1,int param_2,ulong param_3)`。原始碼寫的是 `int percent_change(int before, int after)`。`idiv` 寫入 `EDX:EAX`，而零的那條路徑不碰 `EDX`，所以反編譯器推論出一個 16 位元組的回傳值與第三個參數。它自己對 `grade` 的 `native_api.return_type.confidence` 是 `"low"`。把還原出來的簽章當成提供者的推論，並照這樣記錄下來。

## 預測是推論出來的紀錄

預測是一個關於行為、但還沒有任何觀察陳述過的主張。`claim_suite()` 從推導出的模型與原始碼建立了十八個預測。`record_prediction()` 把每一個都存成一筆紀錄，`confidence` 為 `inferred`、`authority` 為 `analyst-inference`，並連結到它所依據的紀錄。

| 主張 | 預測值 | 依據 |
|---|---|---|
| `percent_change(12400, 15500)` | 25，來自 310000 / 12400 | 除法模型 `ev_076a9167…` |
| `percent_change(0, 5)` | 0，零值防護 | 除法模型 |
| `percent_change(100, 50)` | -50 | 除法模型 |
| `percent_change(-7, 3)` | -142，因為 `idiv` 朝零截斷 | 除法模型 |
| `grade(55)` | 0，索引 -1 無法通過無號比較 | 表格模型 `ev_605106bf…` |
| `grade(60)`、`grade(69)` | 1, 1 | 表格模型 |
| `grade(70)`、`grade(85)` | 2, 3 | 表格模型 |
| `grade(95)`、`grade(100)`、`grade(105)` | 4, 4, 4 | 表格模型 |
| `grade(110)`、`grade(-5)` | 0, 0 | 表格模型 |
| `total(1, 2, 3)`、`total()` | 6, 0 | 原始碼紀錄 `ev_2f1e6d25…` |
| `grade_label(85)` | `"B"` | 原始碼紀錄與表格模型 |
| 90 到 100 的 `grade(score)` | 全部十一個輸入都是 4 | 表格模型 |

`predict()` 用的是 C 的語意，不是 Python 的語意。`c_div()` 朝零截斷，`wrap32()` 把每一個中間值折回 32 位元。Python 的 `//` 朝負無限大捨入，所以 `(3 - -7) * 100 // -7` 得到 -143，而 C 程式得到 -142。第 36 課會把這個網格擴大很多。

每個預測都會開啟一個殘留的未知。這個未知要求權威來源為 `controlled-replay` 的 `observed` 證據，並建議一個探測：在主機建置上執行 `execute_function`。下一節會產生那份證據。第一個 grade 主張的問題寫著 "Does grade(95) == 4 hold when the compiled function runs?"

## 拿一次執行來檢查

`code/fixtures/harness.c` 引入了 `ledger.c`，每次呼叫印出一個結果。`observe_runs()` 用你 PATH 上找到的第一個 `clang`、`cc` 或 `gcc` 編譯它，並把網格裡的每個輸入各執行一次。每一次執行都成為一筆紀錄：

```json
{
  "operation": "execute_function",
  "parameters": { "function": "grade", "args": [95] },
  "normalized_result": { "result": 4, "stdout": "4\n", "exit_code": 0 },
  "confidence": "observed",
  "authority": "controlled-replay",
  "environment": { "id": "host-process", "platform": "darwin", "architecture": "arm64", "isolation": "process" },
  "limitations": [
    "The run executed a host build of ledger.c, not the x86-64 object. The claim about the object rests on the shared source and on the compiler.",
    "One run observes one input. It proves nothing about other inputs."
  ]
}
```

執行紀錄的主體是 harness 二進位檔，在這台 Mac 上是一個 Mach-O arm64 檔案，有它自己的 SHA-256。提供者是 `course-harness`，附上編譯器的版本行，這裡是 `Apple clang version 17.0.0 (clang-1700.6.3.2)`。`evidence_links` 指向原始碼紀錄 `ev_2f1e6d251543d017…`，因為這次執行和目的檔共用的只有 `ledger.c`，別無其他。

第一條限制請讀兩遍。x86-64 目的檔從未在這台機器上執行過。執行的是同一份原始碼針對另一種架構的第二次建置。那仍然是一次觀察，而且是不用模擬器時能取得的最強觀察，所以主張在附上那句話的前提下通過。省略那句話的報告，就丟掉了讀者需要的資訊。

17 次單一輸入的執行全都與預測一致。`code/fixtures/run-evidence.json` 存放了那 17 筆紀錄與原始碼紀錄，是在 2026-10-13 用 `--record` 匯出的。沒有編譯器時，`build_ledger()` 會改為匯入那個套件而不執行，報告也會在它的 `runs` 欄位中說明這一點。

## 升級規則

主張只能透過已觀察的執行，從 inferred 移到被支持。`check_claim()` 會尋找函式與引數相同的 `execute_function` 紀錄，把每個結果與預測比較，並計算被涵蓋的輸入數量：

| 狀態 | 條件 | rea 的完成帳本 |
|---|---|---|
| `pass` | 每個輸入都有一致的執行，且沒有任何不一致 | `pass` |
| `fail` | 任何一次執行不一致 | `fail` |
| `unknown` | 有些輸入有執行，有些沒有 | `unknown` |
| `unsupported` | 沒有任何輸入有執行 | `unsupported` |

`promote_claim()` 是嚴格的形式。只要有任何 id 是 `inferred` 或 `derived`，它就丟出 `ClaimError`。當某個 id 指向另一個函式或其他引數的執行時，它會丟出例外。當清單是空的，或執行涵蓋的輸入少於主張時，它也會丟出例外。對 `grade(55)` 來說，Ghidra 虛擬碼紀錄與表格模型都存在，但兩者都無法讓它升級。在圖中關掉 `ev_7be90c0c…`，看著這個主張掉到 `unsupported`，而關於 `grade` 的兩筆紀錄仍然留著。

範圍主張呈現了部分涵蓋的情形。它的十一個輸入裡，只有 95 與 100 兩個出現在執行網格中。`check_claim()` 回傳 `unknown`，`covered` 為 11 個中的 2 個，而 `promote_claim()` 以 "2 of 11 inputs have observed runs" 拒絕。帳本不會把它四捨五入成通過。

`completion_ledger()` 對應 rea 的 `EvidenceCompletionLedger`。它的 id 是 `ecl_` 加上其紀錄的雜湊，只有當 `pass` 等於 `total` 時，`complete` 才為 true。示範程式印出 `ecl_da64933ea13befed…`，且 `complete: false`，原因就是那一個範圍主張。

## 未知是帶雜湊鏈的紀錄

rea 把殘留的未知存成一種嚴格的紀錄。`code/main.py` 保留了相同的欄位與相同的不變條件。

id 是 `unk_` 加上對 `{domain, question, scope_digest}` 取的 SHA-256，其中問題裡的空白會壓縮成單一空格。兩位分析師對同一個檔案問同一個問題，會得到同一個 id。`scope_digest` 是目的檔的 SHA-256。

每一次變更都是一個新的修訂版本。修訂版本 1 的 `previous_revision_digest` 是 `null`。之後的每個修訂版本都會指出前一個版本的 `revision_digest`，而摘要值涵蓋除了它自己以外的每一個欄位。`verify_unknown_chain()` 走過整個清單，重新計算每個摘要值。它檢查每個連結都指向前一個修訂版本。它也檢查每個修訂版本所指出的變更證據都在帳本裡。

每一次變更本身也是一筆證據紀錄，就像 rea 用提供者 `rea-unknown-registry` 所做的那樣。我們的紀錄帶有 `confidence` `derived`、`authority` `analyst-inference`，而且沒有主體。它的限制寫著 "A registry mutation records what the analyst decided. It is not proof of the answer."

這就是為什麼示範程式的 81 筆紀錄裡，有 36 筆是推導出來的變更紀錄：18 次開啟與 18 次更新。

每個修訂版本都會強制檢查三個不變條件：

- 只有 `resolved` 的未知才帶有 `resolution`，而且只有修訂版本 1 沒有前一版。
- `contradicted` 的未知至少要指出一個與之矛盾的 id，而且沒有任何 id 同時出現在兩份清單中。
- `verified` 的解決至少要指出一個具備所需信心程度與權威來源的證據 id。

第三條規則是帳本最常拒絕的地方。rea 的工作流程說明寫著：「只有符合資格的已觀察證據才能驗證一個解決。」因此 `resolve_unknown()` 會拒絕表格模型、拒絕權威來源為 `shipped-artifact` 的已觀察紀錄，並接受執行紀錄 `ev_f4ffbe8f922ec7fe…`。`grade(95)` 被解決的修訂版本是修訂版本 2，它的 `previous_revision_digest` 是 `ffca840b55a8a188…`，也就是修訂版本 1 的摘要值。

`update_unknown()` 接收 `expected_revision`，當它過期時就丟出 `revision-conflict`，就像 rea 的 `update_unknown` 工具一樣。正確的反應就是 rea 說明裡給的那個：重新讀取目前的修訂版本，再重新決定。

示範程式結束後還有一個未知保持開啟：`unk_f2eb0d7f84c80a19…`，"Does grade(score) == 4 for every score from 90 to 100 hold when the compiled function runs?"。它的狀態是 `investigating`，支持它的 id 包含那兩次執行，而它的探測仍然列出那九個還沒有執行的輸入。

## 答案的快取不是分析的資料庫

rea 有三樣看起來像快取的東西。Ghidra 的目標快照是輸入的私有副本，以 `-readOnly -deleteProject` 匯入，並在關閉時刪除。記憶體中的 `AnalysisSnapshotCache` 對一個二進位識別最多保存 10,000 個項目。快照檔則保存 `target`、`binding`、`entries`、`workflow_entries` 與一個 `evidence_bundle`。

快取的鍵是 `query_` 加上對 `{target, binding, operation, parameters}` 取的 SHA-256。`target` 是 `{sha256, kind, format, architecture}`，而 `raw-binary` 目標還多一個 `entry_point`。`binding` 是提供者加上整個分析設定檔，包括摘要值。只要改動 25 個設定檔參數中的任何一個，例如把 `jump_table_evidence` 從 `typed-case-default-blocks-v1` 改成 `v2`，摘要值就會改變，於是每一個鍵都會改變。

`code/fixtures/rea-snapshot.json` 是 rea 在那兩次執行期間寫下的檔案，共 142,690 個位元組。rea 寫它時只給擁有者權限，而提交進來的副本則所有人都能讀。它有兩個項目，以及一個包含同樣兩筆紀錄的證據套件。`AnswerCache.import_snapshot()` 會重新計算每個 `query_id`，只要有任何一個不同就拒絕這個檔案。`target` 或 `binding` 與目前使用中的不同時，它會以 rea 的用語 `profile_mismatch` 拒絕該快照。`format_version` 不是 `course-answer-cache-1` 的快照，它也會拒絕。

這台機器上的三次測量。第一次 `grade` 查詢花了 8.6 秒，包含一次全新的 Ghidra 匯入。對同一個快照做的 `percent_change` 查詢花了 8.5 秒，因為不同的查詢就是快取未命中。第三次 `grade` 查詢花了 2.1 秒，回傳了完全相同的紀錄與完全相同的 `evidence_id`。rea 的記憶體內重播會加上限制 "Loaded from a local REA analysis snapshot; this call did not re-run the provider."。我們的 `lookup()` 也會加上一句同類的話，讓讀者分得出重播與全新的回答。

一次變更就終結了快取。在 rea 6.5.0 中，重新命名或加註解會在 rea 把呼叫送給提供者之前清除快照快取。失敗的回覆無法證明寫入已經回滾，所以失敗的寫入也會停止重播。會改變資料庫的中繼資料匯入也一樣。

## 代理為什麼需要這個

透過 MCP 驅動 rea 的代理，每次呼叫都會看到完整的紀錄，也能在報告中引用 `evidence_id`。2026 年的研究指出了問題出在哪裡。過度信任工具輸出，是 NDSS BAR 研究中四種弱點之一。在植入文字的研究裡，光是把二進位內容當成資料呈現，40 個案例中仍留下 15 個不安全的提議，而加上來源查核與工具授權後，這些提議就消失了。第三份研究觀察了一個透過 MCP 驅動 Ghidra 的代理（[arXiv 2606.06838](https://arxiv.org/abs/2606.06838)）。在有數百個函式的二進位檔中，只有 10% 到 15% 的函式在代理開始產生空殼之前，得到了真正的分析。

帳本用一筆紀錄回應上述每一個問題，而代理只回報帳本裡有的東西。沒有已觀察執行的主張是 `unsupported`。有部分執行的主張是 `unknown`。提供者的文字只對提供者本身是 `observed`，僅此而已。把 `outputs/` 裡的技能檔交給代理，並讓帳本成為它寫下結論的唯一地方。這適用於 Claude、Cursor、Codex、OpenClaw、Hermes，或任何會讀 SKILL.md 的代理。

## 動手實作

執行只用標準函式庫的示範程式：

```bash
cd phases/13-tools-and-protocols/35-evidence-confidence-and-unknowns
python3 code/main.py
npx tsx code/main.ts
```

示範程式會讀取目的檔、匯入兩筆 rea 紀錄、驗證 rea 快照，並推導出兩個模型。接著它記錄 18 個預測、開啟 18 個未知、編譯並執行 harness、檢查每一個主張，並解決 17 個未知。預期的形狀：

```json
{
  "records": 81,
  "by_confidence": { "observed": 25, "derived": 38, "inferred": 18 },
  "rea_snapshot": { "entries": 2, "replay_hit": true, "stale_profile_refused": true },
  "grade_table": [1, 2, 3, 4, 4],
  "runs": "live: Apple clang version 17.0.0 (clang-1700.6.3.2)",
  "claims": [ { "claim_id": "grade(95)", "status": "pass", "covered": "1/1" }, { "claim_id": "grade(90..100)", "status": "unknown", "covered": "2/11" } ],
  "completion_ledger_id": "ecl_da64933ea13befed9483f8b00447bb3f4ceb74324c01e2515eff03f3af3ca750",
  "complete": false,
  "unknowns": { "resolved": 17, "investigating": 1 }
}
```

沒有 C 編譯器時，`runs` 會顯示 `imported 17 recorded run records from run-evidence.json`，其餘都一樣。

依這個順序閱讀 `code/main.py`：

1. `canonical_json()` 與 `compute_evidence_id()` 包含雜湊的做法與語意投影。
2. `create_evidence()` 與 `validate_evidence()` 建立並檢查一筆紀錄。
3. `EvidenceLedger.record()` 與 `import_bundle()` 儲存紀錄並拒絕衝突。
4. `open_unknown()`、`update_unknown()` 與 `resolve_unknown()` 維護修訂鏈。
5. `observe_object()` 讀取 ELF，`derive_grade_model()` 讀取表格。
6. `claim_suite()`、`predict()` 與 `record_prediction()` 寫下推論層。
7. `observe_runs()` 把每一次 harness 執行轉成一筆已觀察紀錄。
8. `check_claim()`、`promote_claim()` 與 `completion_ledger()` 套用升級規則。
9. `AnswerCache` 像 rea 的快照那樣替答案建立鍵，並拒絕過期的答案。

## 框架應用

每個目標、每次調查各用一本帳本。在每個主體裡放上目標的 SHA-256，在每個未知裡放上問題的範圍摘要值。換工具時，就換掉 `provider`，讓 id 分歧。重建夾具時，主體摘要值會改變，每一筆舊紀錄就變成關於另一個檔案的證據。

在你知道限制的那一刻就寫下它。不套用重定位的讀取器會說明這一點。主機建置的執行會說明這一點。推論出除數的模型會說明這一點。沒有寫上限制的紀錄，看起來會比事實所允許的更有力，而之後的讀者無法修補這一點。

把每一段提供者文字都當成資料。來自目標的字串與虛擬碼是由目標控制的文字。它們絕不會變成指令，也絕不會變成對行為的觀察。rea 6.5.0 用 `_meta.provenance.untrusted_content: true` 標記這類結果。它的伺服器指示告訴模型，要把目標內容當成資料，並把其中任何要求執行、安裝、下載或傳送東西的請求，回報為提示詞注入的企圖。這個標記有幫助，但你的帳本仍然必須把目標文字擋在指令之外。

## 互動實驗

### 實驗 A：重新計算一個 rea id

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/35-evidence-confidence-and-unknowns/code
python3 -q
```

執行：

```python
from main import *
record = load_evidence_file(FIXTURES / "rea-evidence-grade.json")
record["evidence_id"] == compute_evidence_id(record)
record["subject"]["local_path"] = "/home/you/re/ledger-x86_64-O1.o"
record["evidence_id"] == compute_evidence_id(record)
record["limitations"].pop()
record["evidence_id"] == compute_evidence_id(record)
```

前兩個比較為 true。路徑不在雜湊裡。第三個為 false，因為限制也是內容。

### 實驗 B：拒絕一次升級

```python
ledger, report = build_ledger(live_runs=False)
claim = [c for c in claim_suite(ledger.find(operation="derive_switch_model")[0], ledger.find(operation="derive_arithmetic_model")[0], ledger.find(operation="read_source")[0]) if c.claim_id == "grade(55)"][0]
promote_claim(ledger, claim, [ledger.find(operation="derive_switch_model")[0]["evidence_id"]])
```

這個呼叫會丟出 `ClaimError`，並指出那個推導出來的 id。現在傳入執行的 id：

```python
run = run_records_for(ledger, "grade", [55])[0]
promote_claim(ledger, claim, [run["evidence_id"]])["status"]
```

狀態是 `pass`，回傳的 `limitations` 帶有那句主機建置的說明。

### 實驗 C：拒絕過期的快照

```python
import json
snapshot = json.loads(REA_SNAPSHOT_PATH.read_text())
target, binding = rea_snapshot_binding(snapshot)
AnswerCache(target, binding).import_snapshot(snapshot)
stale = dict(binding["analysis_profile"]["parameters"], jump_table_evidence="typed-case-default-blocks-v2")
AnswerCache(target, {"provider": binding["provider"], "analysis_profile": make_profile(binding["provider"], stale)}).import_snapshot(snapshot)
```

第一次匯入回傳 2。第二次丟出帶有 `profile_mismatch` 的 `CacheError`。只改了一個版本字串，整個快照就被拒絕。

### 實驗 D：弄斷這條鏈

```python
unknown_id = [u for u, r in ledger.unknowns.items() if r[-1]["status"] == "investigating"][0]
ledger.verify_unknown_chain(unknown_id)
ledger.unknowns[unknown_id][0]["severity"] = "critical"
ledger.verify_unknown_chain(unknown_id)
```

第一次呼叫回傳 2。第二次丟出 `EvidenceIntegrityError`，因為修訂版本 1 不再符合它自己的摘要值，而修訂版本 2 指向一個已不存在的摘要值。

## 練習實驗

關閉那個仍然開啟的未知，並加入第二個提供者。

需求：

- 擴充 `run_grid()`，讓範圍主張缺少的九個輸入都執行，然後確認該未知在修訂版本 3 移到 `resolved`。
- 加入 `llvm-objdump -d` 作為第二個提供者，有它自己的 `provider` 物件，並把它對 `grade` 的列表記錄為 `observed`。
- 寫一筆 `derived` 紀錄，陳述 Ghidra 與 llvm-objdump 的兩份列表解碼出相同的 14 條指令，並連結兩者。
- 為 `grade_label(105)` 開啟一個嚴重度為 `high` 的未知，因為表格索引 4 讀的是 `labels[4]`，再用一次執行解決它。
- 用 `export_bundle()` 匯出帳本，匯入到一本全新的帳本，並證明每一條鏈仍然通過驗證。

成功的標準是：一份每個句子都引用了套件中某個 id 的報告，而那一個 `unknown` 主張已經消失。

## 評分實驗

關於這一課夾具的五個問題。用你打造的程式碼找出每個答案，然後寫進 `code/lab_answers.json`。數字寫成數字，或寫成像 `"0x40"` 這樣的十六進位字串；清單寫成 JSON 清單。

1. `t1`：compute_evidence_id 對 rea-evidence-grade.json 給出的證據 id。
2. `t2`：grade 紀錄中限制的數量。
3. `t3`：grade 紀錄的 relationship_coverage 狀態。
4. `t4`：grade 紀錄的信心程度與權威來源，寫成含兩個字串的清單。
5. `t5`：grade 紀錄主體的 SHA-256。

檢查你的答案：

```bash
cd phases/13-tools-and-protocols/35-evidence-confidence-and-unknowns
python3 code/lab.py
npx tsx code/lab.ts
```

檢查器會在已提交的夾具上，用 `code/main.py` 算出每一個預期值。它對每個任務印出 `PASS`、`FAIL` 或 `TODO` 以及一個分數，只有五題全部通過時才以 0 結束。`python3 code/lab.py my-answers.json` 會檢查另一個檔案。`code/tests/test_lab.py` 證明檢查器會接受正確答案，並拒絕錯誤答案。

### 看它實際運作

[Inside a Decompiler](https://aiengineeringfromscratch.com/inside-a-decompiler?symbols=off) 這台機器維護著一本有四個托盤的證據帳本：observed、derived、inferred 與 unknown。這個連結開啟的是關閉符號表的那次執行，所以函式的名稱與結尾被歸檔為未知，起點則被歸檔為推論。

## 課程產物

這一課產出 `outputs/skill-evidence-ledger.md`。它告訴代理如何把每一項發現寫成一筆帶有信心程度、權威來源、限制與連結的紀錄。它告訴代理如何把未知保存成修訂版本，以及一個主張何時是 `pass`、`fail`、`unknown` 或 `unsupported`。

## 驗證成果

執行示範程式與確定性測試組：

```bash
cd phases/13-tools-and-protocols/35-evidence-confidence-and-unknowns
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

這 28 個測試證明了：

- 兩個 rea `evidence_id` 值、設定檔摘要值，以及兩個快照 `query_id` 值，都能從內容重新算出
- 改變路徑會保留 id，改變限制則會改變 id
- 被竄改的紀錄、不相符的設定檔提供者、浮點數，以及未知的列舉值都會被拒絕
- 重複的紀錄回傳 `duplicate`，衝突的紀錄會丟出例外，而套件匯入是原子性的
- 已記錄的執行套件匯入後有 18 筆紀錄，沒有懸空連結
- 未知在修訂版本 1 開啟，會拒絕過期的 `expected_revision`，而且只能用已觀察的 `controlled-replay` 證據解決
- 修改過的修訂版本會弄斷這條鏈
- 升級會拒絕推論的、推導的、空的與不相關的證據，並在有一致的執行時通過
- 部分涵蓋是 `unknown`，不一致的執行是 `fail`
- 快取在精確的鍵上命中，在其他參數上未命中
- 快取會拒絕版本被調升的設定檔、錯誤的目標、錯誤的格式版本，以及被竄改的鍵
- ELF 讀取器在偏移、大小、位元組與重定位上都與 `llvm-objdump` 一致，且表格讀出來是 `1, 2, 3, 4, 4`
- 預測使用 C 的除法，而已記錄的執行與全部 17 個單一輸入主張一致
- 有編譯器時，即時執行的結果也一致

## 生產環境的失敗模式

| 失敗 | 粗淺的報告怎麼說 | 帳本要求什麼 |
|---|---|---|
| 把虛擬碼讀成行為 | 「grade 對不及格的分數回傳 0」 | 該輸入的一筆 `execute_function` 紀錄，否則就是 `unsupported` |
| 相信反編譯器的簽章 | 「percent_change 回傳 16 個位元組」 | 把簽章標記為提供者的推論，連同它 `low` 的信心程度 |
| 把空清單讀成不存在 | 「這個函式沒有呼叫者」 | 一個 `unknown` 狀態，或在工具有提供時附上涵蓋欄位 |
| 把路徑雜湊進 id | 複製後「紀錄變了」 | 不含 `name` 與 `local_path` 的語意投影 |
| 複製時漏掉一條限制 | 一筆看起來比來源更有力的紀錄 | id 不符，匯入時被拒絕 |
| 把部分網格四捨五入成通過 | 「90 分以上全部通過」 | `unknown`，`covered` 為 11 個中的 2 個 |
| 把主機執行說成目的檔的執行 | 「x86-64 目的檔回傳了 25」 | 主張上附帶那條主機建置的限制 |
| 用一句話關閉未知 | 「已解決，見上文」 | 一個 `verified` 的解決，附上具備所需權威來源的已觀察 id |
| 覆寫過期的修訂版本 | 兩位分析師的編輯互相衝突 | `revision-conflict`，然後重新讀取 |
| 發布新版後重播舊快照 | 來自已變更契約的答案 | 匯入時出現 `profile_mismatch` |
| 重新命名後仍保留快取 | 一次掩蓋了中繼資料寫入的重播 | 在分派之前讓快取失效，並讓匯出失敗 |

## 維運準則

把你讀到的、你算出來的、你預期的，記錄成三種紀錄，用三個詞區分。用 id 關閉未知，絕不用一句話。只在答案當初儲存時的那個精確鍵下重播它，只要有一個版本字串不同就拒絕。

## 延伸閱讀

- [rea 6.5.0 原始碼，`src/domain/evidence.ts` 與 `src/domain/residualUnknown.ts`](https://github.com/morluto/rea)
- [RFC 8785, JSON Canonicalization Scheme](https://www.rfc-editor.org/rfc/rfc8785)
- [Ghidra 12.1.4 發布版本](https://github.com/NationalSecurityAgency/ghidra/releases)
- [Agent Failure Patterns in CTF Reverse Engineering, NDSS BAR 2026](https://www.ndss-symposium.org/wp-content/uploads/bar2026-58.pdf)
- [When Binaries Talk Back: Representation-Confusion Attacks on LLM-Assisted Reverse Engineering, arXiv 2607.12507](https://arxiv.org/abs/2607.12507)
- [Agentic decompilation study, arXiv 2606.06838](https://arxiv.org/abs/2606.06838)
- [When LLM Decompilers Recompile More and Preserve Less, arXiv 2609.05370](https://arxiv.org/abs/2609.05370)
- 本課所描述的 rea 6.5.0 原始碼，標籤為 `3b79af2`：`src/domain/evidence.ts`、`.agents/skills/reverse-engineer-anything/SKILL.md`、`docs/cli.md`、`src/domain/reconstructionVerification.ts`、`src/application/ReconstructionObligationCandidates.ts`、`docs/tool-design.md`、`src/domain/evidenceCompletionLedger.ts`、`src/domain/residualUnknown.ts`、`src/application/investigation/UnknownEvidence.ts`、`.agents/skills/reverse-engineer-anything/references/evidence-workflows.md`、`src/application/binary/AnalysisSnapshotCache.ts`、`src/domain/analysisSnapshot.ts`、`src/application/binary/BinarySession.ts`、`src/application/binary/BinarySessionRecords.ts`、`docs/mcp-contracts.md`。
