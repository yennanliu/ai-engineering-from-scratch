# 超越原生程式碼：Python、JVM、.NET 與 WebAssembly 位元組碼

> 一個位元組碼檔案，就是一支程式再加上編譯器對它寫下的筆記；這一課要做出幾個讀取器，看清楚每一種容器留下了哪些筆記。

**類型：** 實作
**程式語言：** Python, TypeScript, Java, C#, WebAssembly text
**先修單元：** 階段 13 · 32（從零開始的 ELF）、33（反組譯與控制流程）
**時間：** 約 150 分鐘

## 學習目標

- 讀取 PEP 552 定義的 16 位元組 `.pyc` 標頭，並在不使用 `marshal` 模組的情況下反序列化程式碼物件；這些檔案分別由四個直譯器版本寫出。
- 依 JVMS 第 4 章解析 JVM class 檔：常數池、欄位、方法、`Code` 屬性，以及 `javac -g` 加上的那些表。
- 反組譯 `Ledger.class` 裡的 JVM 操作碼，並在同一份原始碼的四個建置上用 `javap -c` 驗證這份清單。
- 逐個區段讀取 WebAssembly 模組，解碼每個函式本體，並用 `wasm-objdump -d` 驗證結果。
- 走一遍 .NET 組件的 ECMA-335 中繼資料：從 PE 資料目錄一路到 `MethodDef` 列，再到每個方法的 CIL，並用 ILSpy 所用的讀取函式庫核對。
- 針對同一個函式在五種容器中的樣貌，量測每種格式保留了哪些名稱、型別與控制結構，又丟掉了哪些。

## 問題所在

你建置了 `ledger.py`，在 `__pycache__` 裡發現 `ledger.cpython-314.pyc`。你問代理這個檔案裡有什麼。代理跑了一個反編譯器。工具印出 `Unsupported opcode`，還有一行寫著 `# WARNING: Decompyle incomplete`。代理的結論是：這個檔案被混淆過了。

這個檔案並沒有被混淆。它的前兩個位元組是 `2b 0e`，也就是小端序的字 3627。那是 CPython 3.14 寫入的數字，而那個反編譯器的操作碼表只到 3.13。是工具過時了。代理沒有讀標頭，所以分不出這兩者的差別。

第 33 課示範了原生程式碼會遺失什麼：參數名稱、型別，以及變成跳躍表的 `switch`。位元組碼容器遺失得比較少，而且每一種遺失的東西都不一樣。pyc 保留每個變數名稱，卻沒有任何型別。class 檔保留型別，只有在你要求時才保留區域變數名稱。Wasm 模組保留控制結構，名稱則會丟掉，除非有自訂區段帶著它們。.NET 組件把參數名稱留在一張表裡，區域變數名稱則交給另一個檔案。在你知道容器一開始就有哪些筆記之前，你無法判斷任何一種格式上反編譯器輸出的好壞。

這一課用 Python 標準函式庫做出四個讀取器。每一個都從第一個位元組開始讀容器、列出一個函式，並在你自己建置的測試資料上，跟該格式自己的工具做核對。最後一節把 `ledger` 裡的 `grade` 在五種容器中的樣子並排放在一起。

```figure
re-43-five-containers
```

## pyc 標頭就是四個字

PEP 552 把標頭定義為四個 32 位元的字。第一個是魔術數字。第二個是位元欄位。位元 0 設定時，表示檔案是以雜湊為基礎。位元 1 設定時表示 `check_source`：直譯器在匯入時會對原始碼做雜湊並比對。位元 0 未設定時，第三、第四個字是原始碼的 mtime 與原始碼大小。位元 0 設定時，它們存放的是原始碼的 64 位元 SipHash。

魔術數字定義在 `Include/internal/pycore_magic_number.h`。從 3.11 起的規則是：Python 3.n 從 2900 + 50n 開始，發行週期內每有一次位元組碼變更就加一。存起來的標記是這個 16 位元數字後面接 `\r\n`，所以用文字模式開啟 pyc 會讀到錯的魔術數字。最終的值是：3.11 為 3495、3.12 為 3531、3.13 為 3571、3.14 為 3627、3.15 為 3666。Python 3.15.0 於 2026-10-09 發布，但建置這些測試資料的機器上沒有安裝它，所以它的數字取自標頭檔，而不是取自這裡的某個檔案。

測試資料中每個直譯器各有兩個 pyc 檔。`compile_pyc.py` 用 `py_compile.compile(..., dfile="ledger.py")` 寫出它們，因此存起來的檔名是 `ledger.py`，而不是建置機器上的路徑。3.14 檔案的前 16 個位元組：

```text
checked-hash   2b 0e 0d 0a  03 00 00 00  c7 16 c7 fc c5 1d 81 01
timestamp      2b 0e 0d 0a  00 00 00 00  8d 60 cf 6a  f1 01 00 00
```

一個字一個字讀時間戳記標頭。`03 00 00 00` 或 `00 00 00 00` 是旗標字。`8d 60 cf 6a` 是 0x6acf608d = 1791975565，也就是建置檔案當時 `ledger.py` 的 mtime。`f1 01 00 00` 是 497，即原始碼大小。檢查雜湊的那個檔案則改為帶著旗標 3 與八個雜湊位元組。四個直譯器在標頭上除了魔術字以外全都一致：

| 直譯器 | 魔術位元組 | 字 | 檔案位元組數 | `grade.co_code` 位元組數 | `grade` 指令數 |
|---|---|---|---|---|---|
| 3.11.14 | `a7 0d 0d 0a` | 3495 | 1054 | 80 | 31 |
| 3.12.12 | `cb 0d 0d 0a` | 3531 | 937 | 62 | 26 |
| 3.13.12 | `f3 0d 0d 0a` | 3571 | 943 | 70 | 26 |
| 3.14.6 | `2b 0e 0d 0a` | 3627 | 965 | 96 | 35 |

`code/main.py` 裡的 `read_pyc_header()` 會回傳這些欄位，並依據那個字說出版本名稱。`importlib.util.MAGIC_NUMBER` 會為正在執行的直譯器給出同樣的四個位元組。`python3 code/main.py compare` 會用 `PATH` 上找到的每一個 `python3.11` 到 `python3.15` 編譯原始碼。對每一個直譯器，它會把我們的讀取器看到的標頭，跟該直譯器自己回報的事實並排印出。

## Marshal 逐欄位寫出程式碼物件

每個測試資料檔的第 16 個位元組都是 `e3`。那是 `0x80 | ord('c')`：設定了 `FLAG_REF` 的程式碼物件 marshal 型別碼，它告訴讀取器要記住這個物件，以供之後的 `r` 參照使用。marshal 的文件說這個格式是刻意不寫成文件的，而且程式碼物件在版本之間並不相容。這兩句話都是真的，但這個格式仍然小到可以讀懂。`Python/marshal.c` 列出了型別碼：`N` 是 None、`i` 是 32 位元整數、`s` 是 bytes、`z` 與 `Z` 是短 ASCII 字串、`(` 與 `)` 是 tuple、`c` 是程式碼物件、`r` 是反向參照。容器會在它的子項之前先保留自己的參照槽位，所以讀取器也要照做。

`w_complex_object()` 以固定順序寫出程式碼物件。在 3.11 到 3.15 中，順序是 `argcount`、`posonlyargcount`、`kwonlyargcount`、`stacksize`、`flags`（都是 32 位元整數），接著 `code`、`consts`、`names`、`localsplusnames`、`localspluskinds`、`filename`、`name`、`qualname`（都是物件），然後是 `firstlineno`，再來是 `linetable` 與 `exceptiontable`。從第 17 個位元組開始，手動解碼 3.14 檔案的模組程式碼物件：

```text
00 00 00 00   argcount 0
00 00 00 00   posonlyargcount 0
00 00 00 00   kwonlyargcount 0
01 00 00 00   stacksize 1
00 00 00 00   flags 0
f3 22 00 00 00   type 's' with FLAG_REF, 34 bytes of co_code follow
80 00  52 06  74 00  52 01  17 00  74 01 ...
```

程式碼位元組每個指令兩個：`80 00` 是 `RESUME 0`、`52 06` 是 `LOAD_CONST 6`、`74 00` 是 `STORE_NAME 0`、`17 00` 是 `MAKE_FUNCTION`。測試資料中的 3.14 清單印出的也是同樣這五個模組層級的陳述式。`code` 後面是常數，裡面放著四個巢狀的程式碼物件，再後面是 `names`：`('LABELS', 'percent_change', 'grade', 'total', 'grade_label')`。

`code/main.py` 裡的 `Unmarshaller` 能讀這種配置，也能讀 3.9 與 3.10 用的舊配置 —— 在舊配置中，`nlocals`、`varnames`、`freevars` 與 `cellvars` 是各自獨立的欄位。它建出一個 `CodeObject`，屬性名稱跟真正的物件一樣。`varnames` 用 `localspluskinds` 的 `CO_FAST_LOCAL` 位元來篩選 `localsplusnames`。對四個檔案中每一個的 `grade`，它都回傳 `('score', 'bucket')`、`firstlineno` 10，以及非空的 `linetable`。測試 `test_unmarshaller_agrees_with_the_running_interpreter` 會在正在執行的直譯器所寫出的檔案上，把每個欄位跟 `marshal.loads()` 比對。另外三個檔案我們的程式碼讀得懂，但在這個直譯器下 `marshal` 讀不了。

## 四個直譯器，grade 的四種位元組碼

dis 文件在每個版本都帶著同一句警告：位元組碼是 CPython 的實作細節，不保證維持不變。測試資料顯示了這句話對十一行 Python 意味著什麼。每個直譯器都擷取了一份 `python3.1N -m dis ledger.py`。

在 3.11 中，`grade` 這樣開頭：

```text
 11           2 LOAD_FAST                0 (score)
              4 LOAD_CONST               1 (10)
              6 BINARY_OP                2 (//)
             10 STORE_FAST               1 (bucket)
 12          12 LOAD_FAST                1 (bucket)
             14 LOAD_CONST               2 (9)
             16 COMPARE_OP               5 (>=)
             22 POP_JUMP_FORWARD_IF_FALSE     2 (to 28)
```

`BINARY_OP` 位於偏移量 6，下一個指令在 10。中間那兩個位元組是 PEP 659（特化自適應直譯器）的內嵌快取項目。16 的 `COMPARE_OP` 後面接著 22，所以它擁有兩個快取項目。除非你傳入 `show_caches=True`，這些快取是隱藏的。3.12 用 `RETURN_CONST` 取代 `LOAD_CONST` 加 `RETURN_VALUE`，把跳躍改名為 `POP_JUMP_IF_FALSE`，並把 `grade` 從 80 位元組縮小到 62。3.13 改印標籤 `L1` 到 `L4` 而不是偏移量，並給 CLI 加上 `-C`（快取）與 `-O`（偏移量）。3.14 又拿掉了 `RETURN_CONST`，新增 `LOAD_SMALL_INT` 與 `LOAD_FAST_BORROW`，並在每個條件跳躍之後插入 `NOT_TAKEN`：

```text
 12         20       LOAD_FAST_BORROW         1 (bucket)
            22       LOAD_SMALL_INT           9
            24       COMPARE_OP             188 (bool(>=))
            26       CACHE                    0 (counter: 0)
            28       POP_JUMP_IF_FALSE        3 (to L1)
            30       CACHE                    0 (counter: 0)
            32       NOT_TAKEN
```

`-C -O` 清單顯示 `grade` 裡有 13 個 `CACHE` 項目：`BINARY_OP` 之後五個、每個 `COMPARE_OP` 之後一個、每個 `POP_JUMP_IF_FALSE` 之後一個。自適應的測試資料顯示了這些快取的用途。呼叫 200 次之後，`dis.dis(grade, adaptive=True)` 會在一般清單印 `RESUME` 與 `COMPARE_OP` 的地方，印出 `RESUME_CHECK` 與 `COMPARE_OP_INT`；而 `total` 則顯示 `FOR_ITER_LIST`、`BINARY_OP_ADD_INT` 與 `JUMP_BACKWARD_NO_JIT`。特化後的形式存在同一份 `co_code` 位元組裡。pyc 永遠不會包含它們，因為特化是在記憶體中發生的。

這就是反編譯器有版本上限的原因。uncompyle6 3.9.3 表明它接受 Python 1.0 到 3.8 的位元組碼。decompyle3 3.9.3 讀 3.7 與 3.8。xdis 6.3.0 是這兩者背後的跨版本反組譯器，最多讀到 3.13。pycdc 的建置檔中，操作碼表最多到 `python_3_13.cpp`，遇到未知操作碼時會印出 `Unsupported opcode` 並把輸出標記為不完整。PyLingual 宣稱支援 3.6 以來的每個發行版本，並用 3.8 到 3.15 的直譯器重新編譯、檢查自己的輸出。對一個 3.14 檔案來說，前三個會拒絕或失敗，只有後兩個適用。在挑工具之前，先讀魔術字。

## class 檔為自己留了一本字典

JVMS Java SE 25 第 4.1 節把配置寫成單一結構：`magic`、`minor_version`、`major_version`、`constant_pool_count`、常數池、`access_flags`、`this_class`、`super_class`、介面、欄位、方法、屬性。魔術數字是 `0xCAFEBABE`。Java SE 25 虛擬機接受主版本 45 到 69，而次版本 65535 表示這是使用預覽功能的檔案。`Ledger-g.class` 的前十個位元組是 `ca fe ba be 00 00 00 41 00 5e`：主版本 65 是 Java 21，而 `0x5e` = 94 是常數池計數。由 javac 25.0.2 從同一份原始碼建置的 `Ledger-jdk25.class` 開頭是 `ca fe ba be 00 00 00 45`：主版本 69。

常數池就是 class 檔保存自己那本字典的地方。`-g` 建置中的項目 `#13` 是一個 `Methodref`，指向類別 `#8` 與名稱與型別 `#14`。沿著這些索引走下去，會得到 `Ledger.grade:(I)I`，正好就是 `javap -v` 在 `//` 後面印出的內容。描述子 `(I)I` 表示一個 `int` 參數與一個 `int` 結果。`total` 上的 `([I)I` 表示參數是 `int` 陣列。程式碼碰到的每個方法、欄位與類別都有這樣一個項目，而第 4.10 節的驗證器會拒絕指令與這些項目不一致的檔案。`code/main.py` 裡的 `ClassFile` 類別讀取表 4.4 的全部 17 種常數標籤，並把 `Long` 或 `Double` 當成兩個槽位。遇到未知標籤，或在最後一個屬性之後還有位元組時，它會拋出例外。

屬性掛在類別、每個欄位、每個方法，以及 `Code` 屬性本身之上。JVMS 規定虛擬機必須忽略它不認得的屬性，這就是為什麼除錯表可以加上或拿掉，而不改變方法本體。javac 手冊說 `-g` 會產生所有除錯資訊（包括區域變數）、預設只產生行號與原始檔，而 `-g:none` 什麼都不產生。三種建置把這點量測出來：

| 建置 | 位元組數 | 常數池計數 | `LineNumberTable` | `LocalVariableTable` | `SourceFile` | `grade` 程式碼位元組數 |
|---|---|---|---|---|---|---|
| `javac -g` | 1832 | 94 | 7 個方法 | 6 個方法 | 有 | 50 |
| `javac` | 1581 | 82 | 7 個方法 | 無 | 有 | 50 |
| `javac -g:none` | 1404 | 79 | 無 | 無 | 沒有 | 50 |

`grade` 的 50 個程式碼位元組在三個檔案中完全相同，測試也檢查這一點。`-g` 為 `grade` 加上的是一列 `LocalVariableTable`：起點 0、長度 50、槽位 0、名稱 `score`、描述子 `I`。少了它，反編譯器只看得到型別為 `int` 的槽位 0，只好自己編一個名稱。`StackMapTable` 在每個建置中都留著，因為驗證器需要它；`BootstrapMethods` 屬性也留著，因為 `main` 透過 `invokedynamic` 串接字串。

## 手動解碼 tableswitch

JVMS 第 6 章把每個指令定義為一個操作碼位元組，加上該操作碼指定的運算元。分支偏移量是 16 位元有號值，相對於分支操作碼的位址 —— 這跟 x86-64 不同，x86-64 的位移量是相對於下一個指令。`tableswitch` 與 `lookupswitch` 以零到三個填充位元組開頭，讓它們的 32 位元運算元從 4 的倍數位址開始。

`Ledger-g.class` 中 `grade` 從 pc 4 開始的位元組：

```text
aa                 tableswitch at pc 4
00 00 00           padding to pc 8
00 00 00 2c        default: 4 + 44 = 48
00 00 00 06        low 6
00 00 00 0a        high 10
00 00 00 2a        case 6:  4 + 42 = 46
00 00 00 28        case 7:  4 + 40 = 44
00 00 00 26        case 8:  4 + 38 = 42
00 00 00 24        case 9:  4 + 36 = 40
00 00 00 24        case 10: 4 + 36 = 40
```

三十六個位元組、一個指令，就是整個 `switch (score / 10)`，連同 9 與 10 共用的那個 case。第 33 課中同一個 `switch` 的原生建置需要一個邊界檢查、一個 `lea`、一個 `movslq`、一個 `add`、一個間接跳躍，以及另一個區段裡的五個重定位。在這裡，目標就在指令裡，而它們屬於同一組這個事實也在指令裡。

`disassemble_jvm()` 涵蓋全部 202 個已定義的操作碼與它們的運算元寬度，遵循填充規則，並以 `javap` 的方式呈現運算元。`compare_with_javap()` 解析擷取下來的 `javap -c -p` 文字（包括多行的 `tableswitch` 區塊），並對每個指令檢查偏移量、助憶符與運算元。四個建置在 108 個指令中全部 108 個一致。測試 `test_branch_offsets_are_relative_to_the_branch_instruction` 會檢查 pc 1 的 `ifne` 落在 6、13 的 `if_icmpge` 落在 33，以及 30 的 `goto` 跳回 10。

為這幾課從原始碼建置的 radare2 6.2.4 也讀得了同一個檔案。`rabin2 -I` 回報 `arch java`、`lang java 21`、`linenum true` 與 `lsyms true`，這是它對版本與那兩張除錯表的解讀。`pd 14 @ sym.Ledger.grade` 會印出 `tableswitch`，並用箭頭指向它的五個目標。它在這個檔案上也會印出 `Unable to parse code attribute: 2`，這是工具自己點名的限制，也是把 `javap` 留作基準的一個理由。跟 Python 相比，這個格式的反編譯器相當成熟。CFR 0.152 採 MIT 授權。Procyon 0.6.0 與 Vineflower 1.12.0 採 Apache-2.0，而 Vineflower 是支援 Java 21 的 Fernflower 分支。Fernflower 本身位於 IntelliJ Community 儲存庫裡。JADX 1.5.6 涵蓋 Android DEX 格式，而 JD-GUI 的最後一次發布是在 2019 年。Harrand、Soto-Valero、Monperrus 與 Baudry 在 2020 年量測了其中八個。最好的那個對 84% 的類別產生語法正確的輸出，對 78% 產生語意等價的輸出。他們的元反編譯器救回了沒有任何單一工具處理得了的類別中的 37.6%。型別、名稱與經過驗證的堆疊讓這個格式可以被反編譯，但並不會讓任何一個反編譯器變得完整。

## Wasm 模組是一串區段

核心規範把模組定義為前導 `00 61 73 6d 01 00 00 00`（字串 `\0asm` 與版本 1），後面接著區段。每個區段是一個 id 位元組、一個以 LEB128 表示的 `u32` 大小，以及它的內容。id 1 到 13 是已知的區段，每個最多出現一次且依序排列。id 0 是帶名稱的自訂區段，可以出現在任何位置。所有整數都是 LEB128，所以 `e4 00` 是 100，`80 08` 是 1024。`ledger.wasm` 上的 `wasm-objdump -h` 列出七個區段，而 `WasmModule` 找到同樣七個，酬載偏移量也一樣：

| 區段 | 酬載 | 數量 | 它為 ledger 存放了什麼 |
|---|---|---|---|
| Type | 10 到 26 | 3 | `(i32) -> nil`、`(i32, i32) -> i32`、`(i32) -> i32` |
| Import | 28 到 39 | 1 | 型別為 0 的 `env.log` |
| Function | 41 到 46 | 4 | 每個已定義函式的型別索引 |
| Memory | 48 到 51 | 1 | 一頁，沒有上限 |
| Export | 53 到 110 | 5 | `memory` 與四個函式名稱 |
| Code | 113 到 271 | 4 | 23、63、44 與 23 位元組的本體 |
| Data | 273 到 290 | 1 | 位於偏移量 1024 的 `F\0D\0C\0B\0A\0` |

Function 與 Code 區段之所以分開，是為了讓瀏覽器能在整個檔案抵達之前就開始編譯。每個程式碼項目是一個大小、一個區域變數宣告的向量，以及一個運算式。對 `grade` 來說，區域變數向量是 `01 7f`：一組，內含一個 `i32`。那就是 `bucket`，有它的型別，沒有它的名稱。

控制流程在建構上就是結構化的。規範說分支只能以外圍的 `block`、`loop` 或 `if` 結構為目標。標籤以巢狀深度編號。`br_table` 透過一個運算元做間接分支，該運算元是一串標籤的索引。解碼 `grade` 位於檔案偏移量 `0xa3` 的 switch：

```text
0e                  br_table
0b                  11 labels follow
04 04 04 04 04 04   buckets 0 to 5: label 4, the outermost block, returns 0
03 02 01 00         buckets 6, 7, 8, 9: labels 3, 2, 1, 0
00                  bucket 10: label 0, shared with 9
04                  default label 4
```

每個標籤都是一個深度。標籤 0 是最內層的 `block`，它的 `end` 之後的程式碼是 `i32.const 4`，接著 `br 4` 跳出結果區塊。表之前的六個 `block` 指令、十一個標籤，以及表之後的五個 `br` 指令，就是整個 `switch`；驗證器會拒絕任何離開這個結構的分支。`disassemble_wasm()` 會追蹤深度，讓清單像 `wasm-objdump` 那樣縮排，涵蓋從 `unreachable` 到 `i64.extend32_s` 的每個單位元組操作碼，並在兩個建置上都與擷取下來的 `wasm-objdump -d` 在 77 個指令中全部 77 個一致。

名稱是一般模組唯一會丟掉的東西。`wasm-objdump` 仍然印得出 `<grade>`，因為 Export 區段把那個字串對應到函式索引 2，讀取器也照做。在這個 290 位元組的檔案裡，區域變數名稱哪裡都不存在。`wat2wasm --debug-names` 會加上一個名為 `name` 的自訂區段，裡面有模組名稱、函式名稱與區域變數名稱的子區段。檔案增長到 425 位元組。讀取器會為函式 2 找到 `{0: 'score', 1: 'bucket'}`，為函式 3 找到 `{0: 'values', 1: 'count', 2: 'sum', 3: 'i'}`。`wasm-strip` 會再把這個區段拿掉。tool-conventions 儲存庫描述了另外兩種承載方式。DWARF 可以嵌成 `.debug_*` 自訂區段。`sourceMappingURL` 自訂區段可以指向一份原始碼對應表，其中的欄號是二進位檔內的位元組偏移量。

工具鏈在 2026 年間有所變動。2026-09-15 發布的 wabt 1.0.42 移除了 `wasm-decompile`，而這台機器上的 Homebrew 建置正好剩下十一個工具。wasm-tools 1.261.0 提供 `print`、`objdump` 與 `demangle`。Binaryen version_133 提供 `wasm-dis`。radare2 6.2.4 也讀得了這個模組。它的 `rabin2 -I` 顯示 `arch wasm`。它為 `grade` 設的符號從 `0x8e` 開始，也就是區域變數向量開始的地方；而 `wasm-objdump` 把函式標在 `0x8b`，也就是它的大小欄位開始的地方。它的清單用的是舊的助憶符 `get_local`、`set_local`，以及印出標籤數量的 `brtable 11 4 4 ...`。三個工具裡的位元組都一樣，寫法卻不同，所以一次比較必須寫明它是用哪個工具擷取的。為這一課所做的研究，在 Ghidra 的處理器目錄中沒有找到 WebAssembly 處理器模組，而那份目錄並沒有完整讀過。第三方的 ghidra-wasm-plugin v2.4.0 以 Ghidra 12.0 為目標。規範本身是一份持續更新的文件。W3C 的 `wasm-core-2` 頁面是 2026 年 10 月 13 日的候選推薦草案（Candidate Recommendation Draft），其摘要描述的是 3.0 版，而編輯草案也是同一天。

## ECMA-335 中繼資料是程式自己的資料庫

.NET 組件就是一個 PE 檔。`LedgerNet.dll` 以 `MZ` 開頭，有三個名為 `.text`、`.rsrc` 與 `.reloc` 的區段，並宣告機器 `0x14c`，因為編譯器產出的是與平台無關的程式碼。選用標頭的資料目錄 14 —— CLR Runtime Header —— 指向 RVA `0x2008`。ECMA-335 II.25.3.3 定義了那裡的 72 個位元組：

```text
48 00 00 00   Cb 72
02 00 05 00   MajorRuntimeVersion 2, MinorRuntimeVersion 5
78 21 00 00   MetaData RVA 0x2178
84 07 00 00   MetaData size 1924
01 00 00 00   Flags: COMIMAGE_FLAGS_ILONLY
05 00 00 06   EntryPointToken 0x06000005, MethodDef row 5, which is Main
```

位於 RVA `0x2178` 的中繼資料根以簽章 `42 53 4a 42`（讀作 `BSJB`）開頭，接著是版本 1.1 與字串 `v4.0.30319`。後面跟著五個串流標頭：位於偏移量 `0x6c` 的 `#~`，然後是 `#Strings`、`#US`、`#GUID` 與 `#Blob`。II.24.2 規定每種串流最多出現一次。`#~` 串流以一個 `HeapSizes` 位元組開頭（這裡是零，所以每個字串、GUID 與 blob 索引都是兩個位元組寬），再接著一個 64 位元的 `Valid` 遮罩，標出有哪些表存在。共有十四個位元被設定：

| 表 | Id | 列數 | 列大小 | 這些列說了什麼 |
|---|---|---|---|---|
| Module | 0x00 | 1 | 10 | 模組名稱與它的 GUID |
| TypeRef | 0x01 | 21 | 6 | `System.Object`、`System.Console`，還有另外 19 個 |
| TypeDef | 0x02 | 4 | 14 | `<Module>`、`Ledger`，以及兩個編譯器輔助型別 |
| Field | 0x04 | 2 | 6 | `Labels` 與一個靜態陣列初始化器 |
| MethodDef | 0x06 | 6 | 14 | 五個方法與 `.cctor` |
| Param | 0x08 | 5 | 6 | `before`、`after`、`score`、`values`、`score` |
| MemberRef | 0x0a | 16 | 6 | 12 個屬性建構子，以及 `Main` 呼叫的 4 個方法 |
| CustomAttribute | 0x0c | 12 | 6 | 編譯器與 SDK 加上的屬性 |
| StandAloneSig | 0x11 | 3 | 2 | 三個區域變數簽章 |
| Assembly, AssemblyRef, ClassLayout, FieldRva, NestedClass | | 1, 2, 1, 1, 1 | | 識別、參照、配置 |

列大小並沒有存在任何地方。II.22 為每一欄指定一種類別，II.24.2.6 給出大小規則。堆積索引依 `HeapSizes` 是兩個或四個位元組。簡單的表索引在該表少於 65536 列時是兩個位元組。一個可以指向 n 張表、帶 b 個標記位元的編碼索引，在那些表每一張都少於 2^(16-b) 列時是兩個位元組。`CliAssembly` 依這些規則與列數算出 14 個列大小。測試資料中的 System.Reflection.Metadata 傾印回報了同樣的大小與同樣的表偏移量，測試就是這樣證明這些算術的。

III.1.9 定義了權杖（token）：高位元組是表，低三個位元組是從 1 起算的列。`0x06000002` 是 `MethodDef` 第 2 列。那一列的 RVA 是 `0x2060`、名稱 `Grade`，簽章 blob 是 `00 01 08 08`：預設呼叫慣例、一個參數、回傳 `int32`、參數 `int32`。它的 `ParamList` 指向 `Param` 的第 3 列，名稱是 `score`。Param 表就是 ILSpy 能從一個去除符號的發行建置印出 `Grade(int score)` 的原因。在 RVA `0x2060`，方法本體以一個 fat 標頭開始：

```text
13 30         flags 0x13: fat, init locals; size 3 dwords
02 00         MaxStack 2
2d 00 00 00   CodeSize 45
01 00 00 11   LocalVarSigTok 0x11000001
```

`StandAloneSig` 第 1 列存放 `07 01 08`：`LOCAL_SIG`、一個區域變數、`int32`。這個區域變數有型別、沒有名稱。ECMA-335 把區域變數名稱放在 Partition V 的除錯交換格式中，而 .NET SDK 把它們寫進 PDB。這份測試資料是以 `DebugType` none 建置的，所以沒有任何表或檔案帶著 `bucket` 這個名稱。`PercentChange` 則是 tiny 標頭：它的第一個位元組 `3a` 是 `0x0e << 2 | 2`，代表 14 位元組的本體、沒有區域變數、預設堆疊為 8。

`Grade` 的 45 個程式碼位元組用 Partition III 的操作碼表解碼。`switch` 是操作碼 `0x45`，後面接一個 `u32` 計數，以及這麼多個相對於表之後那個指令的 `int32` 目標：

```text
IL_0000: 02           ldarg.0
IL_0001: 1f 0a        ldc.i4.s 10
IL_0003: 5b           div
IL_0004: 0a           stloc.0
IL_0005: 06           ldloc.0
IL_0006: 1c           ldc.i4.6
IL_0007: 59           sub
IL_0008: 45 05 00 00 00 08 00 00 00 06 00 00 00 04 00 00 00 02 00 00 00 02 00 00 00
                      switch (IL_0029, IL_0027, IL_0025, IL_0023, IL_0023)
IL_0021: 2b 08        br.s IL_002b
IL_0023: 1a 2a        ldc.i4.4, ret
```

編譯器在 `switch` 之前先減了 6，所以 case 6 是第一個目標。`disassemble_cil()` 透過這些表把權杖呈現出來：`ldsfld Labels`、`call Grade`、`call System.Console::WriteLine`，以及來自 `#US` 堆積的 `ldstr ' '`。這一切的基準是 `MetaDump`，一個放在測試資料中、建立在 `System.Reflection.Metadata`（ILSpy 內部的函式庫）之上的簡短 C# 程式。它印出每張表的列數、大小與偏移量，每個方法的 RVA、簽章、參數名稱與 IL 位元組，以及 `System.Reflection.Emit.OpCodes` 的 226 個欄位。`compare_with_metadump()` 在全部 246 項檢查上都一致。執行環境的表有 218 個操作碼，外加八個 `prefix` 佔位項。這一課的表有 219 個項目，因為它納入了 III.2.2 的 `no.`，而 Emit 表從來沒有它。

這個格式的工具：ILSpy 11.0（MIT，2026-08-12 發布）透過它的 Avalonia 桌面建置在 macOS 上執行。`ilspycmd` 11.1.0.9782 用 `-il` 印出 IL，並用 `-m 0x06000002` 依權杖選擇方法。dnSpyEx 6.6.0 延續 dnSpy，只支援 Windows。IL 反組譯器 `ildasm` 以 NuGet 套件發布，而不在 SDK 裡。radare2 6.2.4 也讀得了中繼資料：`rabin2 -I` 顯示 `arch cil` 與 `class PE32`，而 `is` 列出 `Ledger.Grade(int:score):int`，其中參數名稱與兩個型別取自 Param 與簽章表。這個建置裡沒有 CIL 反組譯器。這份測試資料用 .NET SDK 8.0.205 建置，因為那是建置機器上安裝的 SDK。.NET 10 從 2025-11-11 起就是現行版本，寫出的是同樣的 ECMA-335 結構。

## 每種容器保留了什麼

把五種容器中的 `grade` 放進同一張表。每一列都來自 `python3 code/main.py keeps`，它會在測試資料上跑過這些讀取器：

| 容器 | 本體位元組數 | 函式名稱 | 參數名稱 | 參數與回傳型別 | 區域變數名稱 | 行號 | 控制流程 |
|---|---|---|---|---|---|---|---|
| ELF 目的檔，clang -O0 | 118 | `.symtab` 中的 `grade` | 無 | 無 | 無 | 無，沒有 `.debug_*` 區段 | 5 個跳躍，以及 1 個透過重定位表的間接跳躍 |
| CPython 3.14 pyc | 96 | `co_qualname` | `score` | 無 | `bucket` | `co_linetable`，第一行為 10 | 4 組比較與 `POP_JUMP_IF_FALSE` |
| JVM class，`javac -g` | 50 | 常數池 | `LocalVariableTable` 中的 `score` | `(I)I` | 除了參數以外無 | `LineNumberTable`，6 列 | 1 個 `tableswitch` |
| WebAssembly | 63 | Export 區段 | 只有在有 name 區段時 | `(i32) -> i32` | 只有在有 name 區段時 | 無 | 6 個巢狀區塊、1 個 `br_table`、4 個 `br` |
| .NET 組件 | 45 | `MethodDef` | `Param` 中的 `score` | `static int32(int32)` | 無，只有 `StandAloneSig` 中的型別 | 沒有 PDB 就無 | 1 個 `switch`、1 個 `br.s` |

這張表解釋了你會看到的反編譯結果。第 34 課把 `int total(const int *, int)` 跟 Ghidra 從原生程式碼推斷出來的 `int total(long param_1, uint param_2)` 做了比較，因為原生程式碼這幾欄一個都沒留。pyc 保留每個名稱、沒有任何型別，而它的控制流程是一堆跳躍，形狀每個版本都在變，所以 Python 反編譯器會隨版本壞掉，但名稱可以免費救回。class 檔保留型別與經過驗證的堆疊，開了 `-g` 就保留名稱，而且把 `switch` 表達成一個指令。Wasm 模組在建構上就保留結構，所以 `wasm2wat` 是無損的往返轉換，唯一的損失是名稱。.NET 組件保留最完整的描述，因為中繼資料表是規範性的，但要知道區域變數的名稱仍然需要 PDB。

這張表告訴你反編譯器手上有什麼可用，以及它的哪些輸出是照抄儲存的事實、哪些是推斷出來的。ILSpy 輸出中的參數名稱是照抄。同一份輸出中的區域變數名稱，除非有 PDB，否則就是推斷。第 35 課把這個差別記錄為每項主張的權威來源。

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/43-bytecode-and-managed-formats
python3 code/main.py
npx tsx code/main.ts
```

輸出是一份 JSON 報告。對每個 pyc，它給出兩種標頭、檔案與 `grade` 的大小、取自擷取清單的指令數與操作碼名稱，以及正在執行的直譯器能否讀取它。對每個 class 建置，它給出版本、大小、除錯表數量，以及與 `javap` 的一致情況。對每個 Wasm 建置，它給出區段、型別、函式、name 區段的內容，以及與 `wasm-objdump` 的一致情況。對組件，它給出 CLI 標頭、串流、各表列數、方法，以及與 System.Reflection.Metadata 的一致情況。最後是保留表，以及在 `PATH` 上找到的直譯器清單。

依這個順序閱讀 `code/main.py`：

1. `Reader` 持有游標與整數寬度。`uleb()` 與 `sleb()` 是 Wasm 與 .NET blob 堆積需要的 LEB128 讀取器。
2. `read_pyc_header()`、`Unmarshaller` 與 `PycFile` 讀取 pyc。`parse_dis_text()` 讀取擷取下來的 `dis` 清單，讓跨版本比較在測試時不需要四個直譯器。
3. `ClassFile` 讀取 class 檔，`disassemble_jvm()` 解碼它的程式碼。`parse_javap_code()` 與 `compare_with_javap()` 是基準檢查。
4. `WasmModule` 讀取區段，`disassemble_wasm()` 連同深度一起解碼一個運算式。`compare_with_wasm_objdump()` 是基準檢查。
5. `CliAssembly` 走過 PE、CLI 標頭、中繼資料根、串流與表。`TABLE_SCHEMAS` 與 `CODED_INDEXES` 就是以資料形式寫出的 II.22 與 II.24.2.6。`disassemble_cil()` 解碼一個本體，`compare_with_metadump()` 負責檢查。
6. `NativeObject` 讀取足夠的 ELF 來列出函式符號，並以第 33 課的清單作為它的文字。`what_each_keeps()` 與 `figure_data()` 建立比較結果。

另外還有五個指令。`python3 code/main.py pyc FILE`、`class FILE`、`wasm FILE` 與 `dll FILE` 會印出你給它們的檔案的結構，以及其中每個函式的清單。`python3 code/main.py compare` 會用 `PATH` 上的每個直譯器編譯 `ledger.py`，並印出每一個寫出了什麼。

## 框架應用

在你自己建置的容器上，依這個順序使用這些讀取器。

1. 讀前幾個位元組，說出格式名稱。兩個位元組後接 `0d 0a` 是 pyc，`ca fe ba be` 是 class 檔，`00 61 73 6d` 是模組，`4d 5a` 且資料目錄 14 有設定則是組件。
2. 讀標頭，寫下它指出的產生器版本。pyc 是魔術字，class 檔是主版本，組件是執行環境與中繼資料的版本字串。
3. 在執行你打算用的每個反編譯器之前，先拿它跟那個版本核對。記下上限，以及工具在哪裡記載了它。
4. 在同一個檔案上執行讀取器與該格式自己的工具，逐列比較。不一致代表讀取器有錯或工具有變，在清單能當作證據之前，兩種情況都必須弄清楚。
5. 為你在意的函式填好保留表。把每個事實標記為保留或遺失，並寫明它來自哪張表、哪個屬性或哪個區段。
6. 到這時候才去讀反編譯器的輸出。把其中每個名稱與型別標記為照抄保留下來的事實，或是推斷。

把基準文字檔跟容器放在一起。當直譯器、JDK、SDK 或 wabt 版本改變時，用 `build_fixtures.sh` 重新建置並重新擷取，因為清單變了，就是測試資料變了。

## 互動實驗

### 實驗 A：先讀標頭，再讀程式碼物件

在 `code` 目錄中開啟 Python：

```bash
cd phases/13-tools-and-protocols/43-bytecode-and-managed-formats/code
python3 -q
```

執行：

```python
from main import *
pyc = load_pyc("ledger.cpython-311.pyc")
pyc.header.to_dict()
pyc.module.names
pyc.functions()["grade"].varnames
len(pyc.functions()["grade"].code)
```

在第一次呼叫之前先寫下魔術字。然後載入 `ledger.cpython-314.pyc`，比較兩個 `code` 的長度。接著在你的直譯器下，對 3.11 檔案試試 `import marshal; marshal.loads(pyc.data[16:])`，並閱讀錯誤訊息。

### 實驗 B：常數池鏈

```python
cls = load_class("Ledger-g.class")
cls.constant(13)
cls.constant(14)
cls.describe_constant(13)
[row["text"] for row in jvm_listing(cls, "grade")]
```

在呼叫 `describe_constant` 之前，先手動從 `#13` 走到 `#8` 與 `#14`，再走到 `Utf8` 項目。然後載入 `Ledger-gnone.class`，在兩者上呼叫 `cls.method("grade").attribute_names()`。`Code` 陣列相同，屬性則不同。

### 實驗 C：深度與標籤

```python
module = load_wasm("ledger.wasm")
[(row["depth"], row["text"]) for row in wasm_listing(module, "grade")]
module.function_name(2)
load_wasm("ledger-names.wasm").names["locals"][2]
```

找到 `br_table` 那一列並讀出它的深度。數一數它之後的 `end` 列，把每一列對應到表中的一個標籤編號。然後打開 `ledger.wat`，找到標籤 3 所指的 `block $six`。

### 實驗 D：從權杖到位元組

```python
asm = load_assembly("LedgerNet.dll")
asm.method("Grade")
body = asm.method_body(asm.method("Grade")["RVA"])
body.fat, body.max_stack, body.code_size, hex(body.local_signature_token)
asm.token_text(0x11000001)
[row["text"] for row in cil_listing(asm, "GradeLabel")]
```

從 `.text` 區段標頭手動算出 RVA `0x2060` 的檔案偏移量，並與 `asm.rva_to_offset(0x2060)` 比較。然後查 `asm.row(0x08, 3)`，找出名稱 `score` 存放在哪裡。

## 練習實驗

在比較中加入第五種原始語言，或在表中加入第六個事實。

要求：

- 用你手上有編譯器的語言寫一個帶迴圈與區域變數的函式，例如 Kotlin 編譯成 class 檔，或 Rust 編譯成 Wasm 模組。把輸出與基準清單連同 `build_fixtures.sh` 中的確切指令一起提交。
- 讓對應的讀取器在每個指令上都與基準一致。只在測試資料需要時才新增操作碼。
- 用新容器擴充 `what_each_keeps()`，並為每種容器多加一個事實：本體是否帶有例外表或 `try` 區域。
- 把新容器加進 `figure_data()`，並重新產生 `site/figures-re-43.js`。
- 寫一個測試：當讀取器把某個事實回報為保留、卻沒有寫明存放它的表、屬性或區段時，測試就失敗。

成功的標準是：`python3 code/main.py keeps` 顯示新的一列，每一格都有證據，而且每項基準比較仍然一致。

## 課程產物

這一課包含 `outputs/skill-bytecode-and-managed-formats.md`。用它把一個位元組碼容器變成一份標頭報告、一份經過核對的單一函式清單，以及一張事實表，把每個名稱、型別與結構標記為保留或遺失。它要求以該格式自己的工具作為基準、在任何反編譯器之前先做版本檢查，並說明每個遺失的事實原本會存放在哪裡。

## 驗證成果

執行示範與確定性測試套件：

```bash
cd phases/13-tools-and-protocols/43-bytecode-and-managed-formats
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

驗證應證明：

- 四個 pyc 標頭帶著魔術字 3495、3531、3571 與 3627，旗標 3 與 8 位元組雜湊；時間戳記檔案則帶著旗標 0、mtime 1791975565 與大小 497
- 3.11 及之後的每個魔術字，都落在 `2900 + 50n` 規則為其發行版本給出的範圍內
- 在正在執行的直譯器所寫出的檔案上，反序列化器回傳的名稱、常數、程式碼位元組、變數名稱與行號表，都與 `marshal.loads()` 相同
- 四個檔案都保留了模組名稱、`grade` 的 `('score', 'bucket')`、第一行 10，以及作為檔名的 `ledger.py`
- 四個版本的 `grade.co_code` 分別是 80、62、70 與 96 位元組，擷取的清單分別有 31、26、26 與 35 個指令
- 3.11 的清單有 `POP_JUMP_FORWARD_IF_FALSE`，3.12 與 3.13 有 `RETURN_CONST`，3.14 有 `LOAD_SMALL_INT`、`LOAD_FAST_BORROW` 與 `NOT_TAKEN`
- 3.14 的 `-C -O` 清單在 `grade` 中顯示 13 個快取項目，其中五個在 `BINARY_OP` 之後，而自適應清單顯示 `COMPARE_OP_INT`
- 沒有 `0d 0a` 的標頭、被截斷的標頭，以及不是程式碼物件的本體，都會拋出 `FormatError`
- 只有正在執行的直譯器所寫出的 pyc 才有指令清單，而且與擷取的 `dis` 輸出相符
- class 檔的主版本為 65 或 69，大小為 1581、1832、1404 與 1581，常數池計數為 82、94、79 與 82
- 常數 `#13` 解析為 `Method Ledger.grade:(I)I`，`#47` 解析為 `String F`
- JVM 反組譯器在四個建置中都與 `javap -c -p` 在 108 個指令中全部 108 個一致
- pc 4 的 `tableswitch` 為 36 位元組，low 6、high 10、default 48，目標為 46、44、42、40、40
- 三種除錯等級改變了屬性數量，而 `grade` 的 50 個程式碼位元組保持相同
- `ifne`、`if_icmpge` 與 `goto` 的目標相對於分支操作碼
- 錯誤的魔術數字、多出的尾端位元組，以及未定義的操作碼，都會拋出 `FormatError`
- 七個 Wasm 區段的酬載偏移量與 `wasm-objdump -h` 印出的相同，而含名稱的建置在 293 到 425 加上了一個 `name` 自訂區段
- 型別、`env.log` 匯入、五個匯出，以及位於 1024 的資料段，都依 `ledger.wat` 所寫的內容解碼
- Wasm 反組譯器在兩個建置中都與 `wasm-objdump -d` 在 77 個指令中全部 77 個一致
- `grade` 有 6 個巢狀區塊、一個標籤為 `4 4 4 4 4 4 3 2 1 0 0`、預設為 4、位於深度 6 的 `br_table`，以及一個 `i32` 區域變數
- 沒有 name 區段時函式名稱來自匯出，區域變數名稱只有在有它時才存在
- LEB128 `e4 00` 是 100、`7f` 是 -1、`80 08` 是 1024，而區塊型別的呈現方式與 `wasm-objdump` 相同
- 錯誤的前導、版本 2，以及未知的操作碼，都會拋出 `FormatError`
- 組件是 PE32，機器 `0x14c`，CLI 標頭位於 RVA `0x2008`，執行環境 2.5、`ILONLY`，進入點 `0x06000005`
- 中繼資料版本是 `v4.0.30319`，存在五個串流，14 張表的列數與列大小都與基準回報的相同
- .NET 讀取器在 246 項檢查中全部 246 項與 System.Reflection.Metadata 一致
- `Grade` 有參數 `score`、簽章 `static int32(int32)`、一個 `MaxStack` 為 2 且有 45 個程式碼位元組的 fat 標頭，以及一個沒有名稱的 `int32` 區域變數
- CIL 的 `switch` 目標，以及 `br.s`、`ldsfld`、`call` 與 `ldstr` 的運算元，都透過表與堆積解析
- CIL 操作碼表涵蓋每個執行環境操作碼，只多加了 `no.`
- 保留表回報參數名稱存在於四種容器中、原生程式碼中沒有，而型別存在於三種容器中
- 示範中的每一行基準比較都是 n 中 n 個
- 互動圖表內嵌的資料與 `figure_data()` 產生的相同

## 生產環境的失敗模式

| 失敗 | 薄弱的工具回報什麼 | 分析必須證明什麼 |
|---|---|---|
| 反編譯器比直譯器舊 | `Unsupported opcode`、輸出被標記為不完整，或聲稱檔案被混淆 | 魔術字、它指出的發行版本，以及工具記載的上限 |
| 用錯的直譯器讀 pyc | `marshal.loads` 拋出例外或回傳亂碼 | 我們的反序列化器能從任何 3.9 到 3.15 的檔案讀出名稱、常數與大小，而指令來自對應版本的 `dis` |
| 把特化操作碼誤當成檔案內容 | 清單中出現 `COMPARE_OP_INT` | pyc 存放的是未特化的形式，特化是在暖機之後於記憶體中發生 |
| 對預設的 javac 建置回報區域變數名稱 | 把 `var1`、`var2` 當成原始碼名稱呈現 | `LocalVariableTable` 只有在 `-g` 時存在，兩種情況下的 50 個程式碼位元組都相同 |
| 分支目標差了一個指令長度 | JVM 清單裡的跳躍落在指令中間 | 偏移量相對於分支操作碼，並與 `javap` 核對 |
| 略過 switch 填充 | `tableswitch` 的 default 錯誤、case 位移 | 零到三個填充位元組對齊到 4 的倍數 pc，五個 case 共 36 位元組 |
| 以為 Wasm 名稱已被去除 | 「沒有符號」 | 匯出為每個被匯出的函式命名，區域變數需要 `name` 區段，`wasm-strip` 只拿掉那個區段 |
| 三個工具、三種寫法 | `get_local` 對 `local.get`、函式位於 `0x8b` 對 `0x8e` | 位元組相同，並寫明比較是用哪份清單擷取的 |
| 用猜的決定表的列大小 | 第一張表之後的每一列都讀錯 | 列大小來自 `HeapSizes`、列數與編碼索引寬度，與基準的相同 |
| 期待發行組件裡有區域變數名稱 | 把 `V_0` 當成原始碼名稱呈現 | 區域變數在 `StandAloneSig` 中有型別，名稱只存在於 PDB 中，而 `DebugType` none 沒有寫出 PDB |
| 讀取器猜測未知的操作碼或型別碼 | 一個看似合理的助憶符 | 帶著偏移量的 `FormatError`，基準比較在那裡停止 |
| 基準擷取自另一個建置 | 測試在過時的文字上通過 | `build_fixtures.sh` 寫明每個工具版本，並寫出 `versions.txt` 與 `sha256.txt` |

## 維運準則

先讀標頭，說出它指向的產生器。用一個會拒絕它不認識的東西的讀取器來讀容器，並在同一個檔案上，用該格式自己的工具核對它的清單。然後，對反編譯器輸出中的每個名稱與型別，說明是容器儲存了它，還是工具推斷了它。

## 延伸閱讀

- [PEP 552: Deterministic pycs](https://peps.python.org/pep-0552/)
- [CPython `Include/internal/pycore_magic_number.h`](https://github.com/python/cpython/blob/main/Include/internal/pycore_magic_number.h)
- [Python `marshal` 模組文件](https://docs.python.org/3/library/marshal.html)
- [CPython `Python/marshal.c`](https://github.com/python/cpython/blob/main/Python/marshal.c)
- [Python 3.14 `dis` 模組文件](https://docs.python.org/3.14/library/dis.html)
- [PEP 659: Specializing Adaptive Interpreter](https://peps.python.org/pep-0659/)
- [PEP 626: Precise line numbers for debugging and other tools](https://peps.python.org/pep-0626/)
- [PEP 790: Python 3.15 Release Schedule](https://peps.python.org/pep-0790/)
- [PyPI 上的 uncompyle6](https://pypi.org/project/uncompyle6/)、[PyPI 上的 decompyle3](https://pypi.org/project/decompyle3/)、[PyPI 上的 xdis](https://pypi.org/project/xdis/)、[GitHub 上的 pycdc](https://github.com/zrax/pycdc)、[GitHub 上的 PyLingual](https://github.com/syssec-utd/pylingual)
- [The Java Virtual Machine Specification, Java SE 25, Chapter 4: The class File Format](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-4.html)
- [The Java Virtual Machine Specification, Java SE 25, Chapter 6: The Java Virtual Machine Instruction Set](https://docs.oracle.com/javase/specs/jvms/se25/html/jvms-6.html)
- [javac 手冊，Java SE 25](https://docs.oracle.com/en/java/javase/25/docs/specs/man/javac.html) 與 [javap 手冊](https://docs.oracle.com/en/java/javase/25/docs/specs/man/javap.html)
- [CFR](https://www.benf.org/other/cfr/)、[Procyon](https://github.com/mstrobel/procyon)、[Vineflower](https://github.com/Vineflower/vineflower)、[intellij-community 中的 Fernflower](https://github.com/JetBrains/intellij-community/tree/master/plugins/java-decompiler/engine)、[JADX](https://github.com/skylot/jadx)
- [Harrand, Soto-Valero, Monperrus, Baudry, "Java Decompiler Diversity and its Application to Meta-decompilation" (JSS 2020)](https://arxiv.org/abs/2005.11315)
- [ECMA-335, Common Language Infrastructure, 6th edition (June 2012)](https://ecma-international.org/publications-and-standards/standards/ecma-335/)
- [PE Format, Microsoft Learn](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format)
- [System.Reflection.Metadata.Ecma335.TableIndex](https://learn.microsoft.com/en-us/dotnet/api/system.reflection.metadata.ecma335.tableindex)
- [GitHub 上的 ILSpy](https://github.com/icsharpcode/ILSpy)、[NuGet 上的 ilspycmd](https://www.nuget.org/packages/ilspycmd)、[GitHub 上的 dnSpyEx](https://github.com/dnSpyEx/dnSpy)
- [WebAssembly Core Specification: Binary Format, Modules](https://webassembly.github.io/spec/core/binary/modules.html) 與 [Values](https://webassembly.github.io/spec/core/binary/values.html)
- [WebAssembly Core Specification: Custom Sections (name section)](https://webassembly.github.io/spec/core/appendix/custom.html)
- [WebAssembly tool-conventions: Debugging](https://github.com/WebAssembly/tool-conventions/blob/main/Debugging.md)
- [wabt 1.0.42 發布說明](https://github.com/WebAssembly/wabt/releases/tag/1.0.42)、[wasm-tools](https://github.com/bytecodealliance/wasm-tools)、[Binaryen](https://github.com/WebAssembly/binaryen)、[ghidra-wasm-plugin](https://github.com/nneonneo/ghidra-wasm-plugin)
- [GitHub 上的 radare2](https://github.com/radareorg/radare2)，為這一課從原始碼建置的 6.2.4 版
