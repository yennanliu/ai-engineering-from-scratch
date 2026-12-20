# 動態分析你自己的程式：除錯器、追蹤，以及確認靜態主張

> 一次中斷點命中，是對某個建置的某一次執行所做的一項觀察。這一課建出一個測試框架，把這些觀察轉成針對靜態課程所提主張的「已確認」、「已推翻」與「未觀察到」判定。

**類型：** 實作
**程式語言：** Python, TypeScript, C, arm64 assembly, lldb command language
**先修單元：** 階段 13 · 33（反組譯與控制流程）、階段 13 · 35（證據、信心程度與未知）
**時間：** 約 130 分鐘

## 學習目標

- 說明除錯器在 Linux（`ptrace`）與 macOS（Mach task port 與 exception port）上需要作業系統提供什麼，以及為什麼沙箱中的 shell 無法啟動受除錯程式。
- 依名稱與依列表位址設定軟體中斷點，設定硬體監看點，並說出處理器對兩者施加的限制。
- 從 Python 以批次模式驅動 lldb，用一個停止掛鉤在每次停止時記錄暫存器、記憶體與堆疊框變數，再把逐字紀錄解析回一條時間軸。
- 拿那條時間軸檢查第 32、33、34 與 41 課的靜態主張：引數暫存器、結構欄位偏移量、條件分支走了哪一條邊，以及發生了哪些呼叫。
- 對 `-O2` 建置執行同一份計畫，解讀那些解析成功卻從未命中的中斷點，並說出這證明了什麼、沒證明什麼。
- 儲存並載入核心傾印檔，並說出堆疊式的核心傾印會遺漏什麼。
- 對照 gdb 與 lldb 的指令集，並把 `strace`、`ltrace`、`bpftrace`、`dtrace` 與 `rr` 連同其版本與授權，放到正確的作業系統上。
- 說出讓 lldb 能除錯你自己建置之二進位檔的 macOS 程式碼簽署事實，以及它會拒絕的兩種情況。

## 問題所在

第 41 課從 DWARF 讀出 `struct account`，說 `balance` 位在偏移量 4。第 33 課建出 `classify` 的控制流程圖，說當餘額為負時，第一個分支會走向 `return -1` 區塊。第 32 課說前兩個引數會進到 `x0` 與 `x1`。這些句子每一句都是從位元組推導出來的。沒有一句是觀察到的。

接著有個代理讀了同一個程式，回報「main 呼叫了 `bump`、`classify` 與 `sum_balances`」。符號表列出了這三個函式，所以這句話看起來很穩。你用 `-O2` 建置程式，在每個函式上設中斷點，然後執行。行程印出它的四行輸出就結束了。每個中斷點都回報 `hit count = 0`。

代理對原始碼的理解沒有錯。它錯在被問到的那個建置。編譯器把三次呼叫全部內聯，並把 `sum_balances(rows, 3)` 折疊成常數 315。要知道這台機器上這個二進位檔的實情，唯一的方法就是在除錯器底下執行它，親眼看看。

這一課建出一個替你去看的測試框架。它編譯 `account.c`、讀取列表、規劃一次 lldb 工作階段、執行它，然後拿停止點所顯示的內容為每項靜態主張評分。評分有三種結果。`confirmed` 表示某個停止點顯示這項主張在這次執行中為真。`refuted` 表示某個停止點顯示它為假。`not-observed` 表示沒有任何停止點能檢驗它，而紀錄會說明原因。第 35 課接著會把每個判定存成一筆 `observed` 紀錄，權威等級為 `controlled-replay`。

```figure
re-42-run-timeline
```

## 除錯器是三項系統服務加一張表

對於一個它並不擁有程式碼的行程，除錯器會做四件事。它讓行程停下、讀寫行程的暫存器、讀寫行程的記憶體，並在行程再次停下時得到通知。核心以服務的形式提供這些功能，而這些服務因作業系統而異。

在 Linux 上，這項服務是 `ptrace(2)`。手冊頁說它「provides a means by which one process (the tracer) may observe and control the execution of another process」（提供一種方法，讓一個行程〔追蹤者〕可以觀察並控制另一個行程的執行）。`PTRACE_TRACEME` 讓子行程宣告它的父行程將追蹤它，`PTRACE_ATTACH` 接管一個不相關的行程，`PTRACE_PEEKDATA` 讀取「a word at the address addr in the tracee's memory」（被追蹤者記憶體中位址 addr 處的一個字組），`PTRACE_GETREGS` 讀取暫存器，`PTRACE_SINGLESTEP` 執行一道指令。Yama 模組會限制附加：`/proc/sys/kernel/yama/ptrace_scope` 的預設值 1 表示「the target process must be a descendant of the caller」（目標行程必須是呼叫者的後代），2 表示只有管理員可以附加，3 表示誰都不行。

在 macOS 上，`ptrace` 是一個比較小的介面。Apple 的手冊列出 `PT_TRACE_ME`、`PT_ATTACHEXC`、`PT_STEP`、`PT_CONTINUE` 與 `PT_KILL`，並說使用 `PT_ATTACHEXC` 時「Signals from the child go to the parent as Mach exceptions」（子行程的訊號會以 Mach 例外的形式送到父行程）。記憶體與暫存器完全不經過 `ptrace`。lldb 的 `debugserver` 呼叫 `task_for_pid()` 取得行程的 Mach task port，再呼叫 `task_set_exception_ports()`，讓中斷點以例外訊息的形式送達。系統常駐程式 `taskgated` 決定誰可以呼叫 `task_for_pid`。

在這一課保留的一份逐字紀錄中，你可以看到這種設計的代價。工作階段的 shell 在 Seatbelt 沙箱底下執行。同一份計畫在沙箱外會產生十一個停止點，在沙箱內則產生這個：

```text
(lldb) run
error: process exited with status -1 (attach failed ((os/kern) invalid address))
```

行程被建立了，然後卻無法被接管。這個錯誤關乎除錯器的權限，對程式本身則什麼都沒說。測試框架把它記錄為啟動失敗，零個停止點，沒有任何判定。

那張表就是中斷點表。除錯器記得它在哪個位址替換掉了哪個指令位元組，這樣在你繼續執行時才能把原本的放回去，而且它會逐一位置計算命中次數。`breakpoint list` 會印出這張表，測試框架在每次執行的最後都會讀取它。

## 中斷點：替換一個位元組或一個字組

軟體中斷點是一道處理器會在其上觸發陷阱的指令，寫在你想停下的那道指令的開頭位元組上。在 x86-64 上，那是 `INT3`，操作碼 `CC`，長度一個位元組，Intel 手冊把它描述為「intended for calling the debug exception handler」（用來呼叫除錯例外處理常式）。在 arm64 上，那是 `BRK #imm16`，一道四位元組的指令，它的例外「records the exception in ESR_ELx, using the EC value 0x3C」（以 EC 值 0x3C 把例外記錄在 ESR_ELx 中）。Arm 手冊補充說，偏好的返回位址就是那道 `BRK` 指令本身，這就是為什麼停止點回報的是被替換之指令的位址，而不是它的下一道。

lldb 可以依名稱、依檔案與行號，或依位址設定中斷點。依名稱設定時，它會跳過序言（prologue）：

```text
(lldb) breakpoint set -n bump
Breakpoint 1: where = account-O0`bump + 12 at account.c:13:19, address = 0x00000001000004bc
```

`bump + 12` 是第四道指令。它前面的三道是 `sub sp, sp, #0x10`、`str x0, [sp, #0x8]` 與 `str w1, [sp, #0x4]`，也就是 DWARF 行號表歸屬到函式開頭那一行的堆疊框設定。在這個停止點上，`x0` 與 `x1` 仍然存放著引數，因為序言只是複製了它們。

依位址設定時，lldb 需要知道這個位址屬於哪個模組。在行程存在之前直接寫 `breakpoint set -a 0x100000504`，那只是一個背後沒有區段的載入位址，而在第一次測試中，它在整次執行中都維持 `unresolved`，`hit count = 0`。測試框架使用的形式會指名模組：

```text
(lldb) breakpoint set -a 0x100000504 -s account-O0
Breakpoint 4: address = 0x0000000100000504
```

加上 `-s` 之後，這個數字就是 `account-O0` 內部的檔案位址，lldb 會加上載入位移（slide），執行結束後該位置顯示 `resolved, hit count = 2`。第 33 課的列表給的是檔案位址，所以這正是把靜態列表連結到動態停止點的形式。

### 手動解碼分支

`-O0` 下 `classify` 的第一個條件分支，是位於 `0x1000004f0` 的字組 `36f800a8`，`llvm-objdump` 把它印成 `tbz w8, #0x1f, 0x100000504`。依照 Arm A64 對 `TBZ` 的編碼來解碼它。

1. 位元 31 是 `b5`，也就是位元編號的最高位元。它是 0。
2. 位元 30 到 25 是 `011011`，測試並分支（test-and-branch）指令群組。位元 24 是 0，選的是 `TBZ` 而不是 `TBNZ`。
3. 位元 23 到 19 是 `b40`，位元編號的低五位元：`11111` = 31。由於 `b5` = 0，受測的位元是 31，也就是 32 位元值的符號位元。
4. 位元 18 到 5 是 `imm14`：`00000000000101` = 5。分支偏移量是 `imm14 * 4` = 20 = `0x14`，所以目標是 `0x1000004f0 + 0x14 = 0x100000504`。
5. 位元 4 到 0 是 `Rt`：`01000` = 8，所以暫存器是 `w8`。

`w8` 是在前一道指令由 `ldr w8, [x8, #0x4]` 載入的，也就是偏移量 4 的 `a->balance`。`TBZ` 在該位元為零時分支。符號位元為零時分支成立，也就是 `balance >= 0`。原始碼寫的是 `if (a->balance < 0) return -1;`，所以編譯器把條件反轉了：成立的那條邊會跳過 `return -1` 區塊，而位在 `0x1000004f4` 的落空路徑（fall-through）則會進入它。因此測試框架所帶的靜態主張，是一項附帶述詞的邊主張：當 `a->balance >= 0` 時走成立邊，否則走落空路徑。第二個分支的提升方式相同。`subs w8, w8, #0xc8` 計算 `balance - 200`，而 `b.le 0x100000524` 在其結果至多為零時成立，也就是 `balance <= 200`。

## 監看點屬於硬體，而且數量很少

監看點會在某個位址的記憶體被存取時讓行程停下。它不可能是一道被替換的指令，因為任何地方的任何指令都可能做這次存取。因此處理器帶有一小組位址比較器。在 x86-64 上，它們是除錯暫存器：`DR0` 到 `DR3` 存放「the addresses of up to 4 breakpoints」（最多 4 個中斷點的位址），`DR7` 則逐一啟用它們，並設定條件（執行、寫入或讀寫）與長度（1、2、4 或 8 位元組）。在 arm64 上，成對出現的是 `DBGWVR<n>_EL1`，它「holds the data virtual address used for watchpoint matching」（存放用於監看點比對的資料虛擬位址），以及負責控制的 `DBGWCR<n>_EL1`，而 Arm 手冊說「An implementation can include between 2-64 watchpoints」（一個實作可以包含 2 到 64 個監看點）。

lldb 會回報它拿到的數量：

```text
(lldb) watchpoint set variable a->balance
Watchpoint created: Watchpoint 1: addr = 0x16fdfe00c size = 4 state = enabled type = m
(lldb) watchpoint list
Number of supported hardware watchpoints: 4
```

這台機器上有四個。被監看的位址 `0x16fdfe00c` 是 `x0 + 4`：`bump` 停止點上的結構指標，加上 `balance` 的 DWARF 偏移量。`size = 4` 就是那個 `int`。`type = m` 表示修改（modify）。槽位用完時，lldb 會拒絕下一個監看點；而且因為一個未對齊、或大小不是 2 的冪次的區域可能佔用兩個槽位，你能設定的監看點數量可能比四個還少。

資料監看點是在存取之後才回報。Intel 手冊說「an instruction that writes memory overwrites the original data before the debug exception generated by a data breakpoint is generated」（寫入記憶體的指令會在資料中斷點產生除錯例外之前就覆寫原始資料），而 lldb 會在自己的快取中保留舊值，好把兩者都印出來：

```text
Watchpoint 1 hit:
old value: 250
new value: 255
* thread #1, queue = 'com.apple.main-thread', stop reason = watchpoint 1
    frame #0: 0x00000001000004d0 account-O0`bump(a=0x000000016fdfe008, by=5) at account.c:14:12
```

停止點在 `0x1000004d0`，也就是 `0x1000004cc` 處 `str w8, [x9, #0x4]` 的下一道指令。在解析輸出之前，有一個怪癖值得知道。在 `watchpoint set` 之後，lldb 會立刻印出 `Watchpoint 1 hit:`，舊值是空的，`new value: 250`。那是初次讀取，測試框架會忽略沒有舊值的命中。

## 逐步執行、停止掛鉤與批次模式

lldb 的指令文法是 `<noun> <verb> [-options] [arguments]`。逐步執行的動詞有 `thread step-in`（`s`）、`thread step-over`（`n`）、`thread step-inst`（`si`）、`thread step-inst-over`（`ni`）與 `thread step-out`（`finish`）。`thread until 12` 執行到某一行。`thread return <expr>` 帶著一個值提早返回。測試框架不做逐步執行。它在規劃好的位址停下，讓停止掛鉤負責讀取：

```text
target stop-hook add -o "register read x0 x1 pc" -o "memory read -s4 -fx -c24 $x0" -o "frame variable -P 1"
```

`-o` 可以重複，指令會在每個停止點依序執行。`register read` 指名兩個引數暫存器與程式計數器。`memory read -s4 -fx -c24 $x0` 從 `x0` 中的位址開始，以十六進位印出 24 個四位元組字組，共 96 位元組，也就是三列 `struct account`。`frame variable -P 1` 印出引數與區域變數，並把指標展開一層，所以 `a` 會顯示它的五個欄位。

批次模式是 `lldb -b`。手冊說 `--batch` 會執行來自 `-s`、`-S`、`-o` 與 `-O` 的指令然後結束，而若某個指令「due to a signal or crash」（因為訊號或當機）而停下，「the debugger will return to the interactive prompt」（除錯器會回到互動提示字元）。測試框架把計畫寫進一個檔案，並用 `-s` 傳入。有一個設定很重要：`settings set interpreter.stop-command-source-on-error false`。少了它，在行程結束後的第一個 `continue` 就會終止整個檔案，`breakpoint list` 永遠不會執行。有了它，lldb 會印出 `error: Process must be launched.` 然後繼續往下。

輸出形狀的兩項事實決定了解析器的運作方式。第一，掛鉤的輸出是在掛鉤執行時印出的，而帶有 `frame #0` 那一行的 `Process N stopped` 區塊是之後才印出。因此解析器會把暫存器、記憶體與變數的行收集成一個待處理區塊，並把它附到接下來看到的第一個 `frame #0` 行。程式計數器位在 `dyld` 的 `_dyld_start` 的區塊，是程式開始執行前的進入停止點，永遠不會有任何 `frame #0` 認領它。第二，帶 `--auto-continue` 的中斷點根本不會回報它的停止，停止掛鉤也不會為它執行。這個測試框架的第一版用了 auto-continue，結果什麼都沒記錄到。計畫改用一般的中斷點，以及固定預算的 `continue` 指令。

## 計畫來自列表

`Plan.commands()` 從它即將執行之二進位檔的 `llvm-objdump -d` 文字建出指令檔。對 `account-O0` 而言：

```text
breakpoint set -n bump
breakpoint set -n classify
breakpoint set -n sum_balances
breakpoint set -a 0x100000504 -s account-O0
breakpoint set -a 0x1000004f4 -s account-O0
breakpoint set -a 0x100000524 -s account-O0
breakpoint set -a 0x100000514 -s account-O0
target stop-hook add -o "register read x0 x1 pc" -o "memory read -s4 -fx -c24 $x0" -o "frame variable -P 1"
run
watchpoint set variable a->balance
watchpoint list
continue
...
breakpoint list
watchpoint list -v
```

三個名稱中斷點是函式入口。四個位址中斷點，是 `Listing.conditional_branches()` 在 `classify` 中找到的每個條件分支的目標與落空路徑：`0x1000004f0` 的 `tbz` 與 `0x100000510` 的 `b.le`。監看點設在第一個停止點，計畫預期那會是 `bump`。接著是十六個 `continue` 指令，比任何一次執行所需的都多，多出來的會在行程結束後無害地失敗。這份預算不是關於程式的知識。它是一個上限。

主張由 `claims_for()` 從同樣的輸入建出：

| Id | 種類 | 主張 | 來源 |
|---|---|---|---|
| `arg-registers` | argument-register | 在每個入口，前幾個引數都進到 `x0` 與 `x1` | 第 32 課與 AAPCS64 |
| `field-offsets` | field-offset | `struct account` 是 32 位元組，`kind` 在 0、`balance` 在 4、`code` 在 8、`rate` 在 16、`label` 在 24 | 第 41 課與 DWARF dump |
| `branch-1` | branch-taken | `0x1000004f0` 的 `tbz` 在 `a->balance >= 0` 時走向 `0x100000504`，否則走向 `0x1000004f4` | 第 33 課的邊與第 34 課的提升 |
| `branch-2` | branch-taken | `0x100000510` 的 `b.le` 在 `a->balance <= 200` 時走向 `0x100000524`，否則走向 `0x100000514` | 第 33 課的邊與第 34 課的提升 |
| `calls` | call-edge | `main` 呼叫 `bump` 一次、`classify` 三次、`sum_balances` 一次 | 原始碼文字與 `nm` |
| `store-once` | store | `bump` 寫入 `a->balance` 一次，新值等於舊值加上 `by` | 第 34 課的虛擬碼 |
| `stride` | struct-stride | `list[i].balance` 位在 `list + 32*i + 4` | 第 41 課與 psABI 聚合規則 |
| `output` | behaviour | 程式印出 `class 0 1 -1` 與 `sum 315` | 原始碼的算術 |

欄位偏移量來自 `struct_layout()`，它從 dSYM dump 中讀取帶 `DW_AT_byte_size (0x20)` 的 `DW_TAG_structure_type`，以及五筆帶有 `DW_AT_data_member_location` 的 `DW_TAG_member` 項目。計畫從不手打數字 4。它是讀出來的。

## -O0 下的執行：十一個停止點

第一個停止點是 `bump` 中斷點。掛鉤在停止區塊之前印出了這些：

```text
      x0 = 0x000000016fdfe008
      x1 = 0x0000000000000005
      pc = 0x00000001000004bc  account-O0`bump + 12 at account.c:13:19
0x16fdfe008: 0x00000073 0x000000fa 0x00000009 0x00000000
0x16fdfe018: 0x00000000 0x3ff40000 0x00000719 0x00000001
0x16fdfe028: 0x0000006c 0xffffffd8 0x00000003 0x00000000
0x16fdfe038: 0x00000000 0x40000000 0x00000721 0x00000001
(account *) a = 0x000000016fdfe008 {
  kind = 's'
  balance = 250
  code = 9
  rate = 1.25
  label = 0x0000000100000719 "savings"
}
(int) by = 5
```

拿 DWARF 偏移量來讀第一列的八個字組。偏移量 0 的字組 0 是 `0x73`，也就是 `'s'`，即 `kind` 位元組，後面接著三個填充位元組。偏移量 4 的字組 1 是 `0xfa` = 250，即 `balance`。偏移量 8 的字組 2 是 `0x9`，即 `code`，一個位在低半部的 `short`，上方有兩個填充位元組。偏移量 12 的字組 3 是對齊到 8 位元組的 `double` 之前的填充。偏移量 16 的字組 4 與 5 是 `0x3ff4000000000000`，也就是 1.25 的 IEEE-754 編碼。偏移量 24 的字組 6 與 7 是 `0x100000719`，即指向 `__TEXT` 的 `label` 指標。接下來的八個字組以 `0x6c` = `'l'` 與 `0xffffffd8` = -40 開頭：32 位元組之後的第三列 `loan`。每個數字都與 `frame variable` 一致，所以 `_check_layout()` 在這個停止點把 `field-offsets` 記錄為 `confirmed`，而在 `x0` 存放結構指標的十一個停止點中，它每一次都會再記錄一次。

`x0` 等於 `a`，`x1` 等於 `by`，所以 `arg-registers` 在這個入口得到確認。測試框架只比較宣告過的引數。在 `classify` 的停止點，`x1` 仍然讀到 `0x5`，那是 `bump` 留下來的，而 `classify` 只有一個引數，所以沒有任何東西拿來與它比較。一個沒有引數存放其中的暫存器只是雜訊，而第 32 課的主張對它隻字未提。

第二個停止點是監看點，舊值 250，新值 255，`by` = 5。整次執行只有一次命中，所以 `store-once` 得到確認。接著是 `classify` 的三次啟動，每次都有它的入口停止點，以及一或兩個邊停止點：

| 停止點 | 位址 | 停止原因 | 它檢驗什麼 |
|---|---|---|---|
| 2 | `0x1000004e8` | breakpoint 2.1 | 入口，`a->balance` = 100，`x0` = `a` |
| 3 | `0x100000504` | breakpoint 4.1 | `tbz` 成立，100 >= 0，`branch-1` 確認 |
| 4 | `0x100000524` | breakpoint 6.1 | `b.le` 成立，100 <= 200，`branch-2` 確認 |
| 5 | `0x1000004e8` | breakpoint 2.1 | 入口，`a->balance` = 255 |
| 6 | `0x100000504` | breakpoint 4.1 | `tbz` 成立，255 >= 0 |
| 7 | `0x100000514` | breakpoint 7.1 | `b.le` 落空，255 > 200 |
| 8 | `0x1000004e8` | breakpoint 2.1 | 入口，`a->balance` = -40 |
| 9 | `0x1000004f4` | breakpoint 5.1 | `tbz` 落空，-40 < 0 |
| 10 | `0x100000544` | breakpoint 3.1 | `sum_balances` 入口，`x1` = 3 |

`_check_branches()` 把停止點分組成各次啟動，讀取入口處的餘額，並針對每個邊停止點，算出提升後之述詞所預測的後繼。五個邊停止點，五次一致：`branch-1` 確認三次，`branch-2` 確認兩次。停止點 5 顯示餘額為 255，正是監看點看到被寫入的那個值。這次執行是同一個程式，證據彼此相連。

在停止點 10，掛鉤從 `list` 讀了 24 個字組。`_check_stride()` 取出字組 1、字組 9 與字組 17，也就是偏移量 4、36 與 68：100、255 與 -40。它把每一個值與 `classify` 在同一位址看到的餘額比較，把它們加總成 315，再與程式印出的 `sum 315` 那一行比較。接著行程以狀態 0 結束，而 `breakpoint list` 顯示名稱中斷點的命中次數為 1、3、1，四個邊的命中次數為 2、1、1、1。八項主張全部以 `confirmed` 作結，背後有 25 筆紀錄，其中 23 筆綁定到某個停止點，兩筆綁定到完成的執行。

## -O2 下的執行：零個停止點

同一份原始碼在 `-O2` 下是另一個程式。`main` 的 `llvm-objdump -d` 有四道 `bl` 指令，全都指向 `printf`。原本呼叫的位置換成了 `mov w8, #-0x1`、`mov w8, #0x1`、經由 `xzr` 的零，以及 `mov w8, #0x13b`，也就是 315。編譯器在編譯期就算出了每一個結果。`nm` 仍然列出 `_bump`、`_classify` 與 `_sum_balances`，因為它們是外部函式，非內聯的副本必須存在，讓其他目標檔可以呼叫。dSYM 對這四個函式都有 `DW_TAG_subprogram` 項目，而 `DW_TAG_inlined_subroutine` 項目為零，所以連除錯資訊都沒有記錄這次內聯。

這個建置的計畫有三個名稱中斷點，沒有邊中斷點。`-O2` 下的 `classify` 是六道指令：`ldr`、`cmp`、`cset`、`cmp`、`csinv`、`ret`，其中沒有條件分支。來自 `-O0` 列表的邊主張在這個二進位檔中沒有位址，測試框架也不會把它們帶過來。關於某條邊的主張，屬於列表中有那條邊的那個建置。

執行結果：

```text
(lldb) breakpoint set -n bump
Breakpoint 1: where = account-O2`bump at account.c:13:16, address = 0x0000000100000460
(lldb) run
sizeof 32 align 8
offsets 0 4 8 16 24
class 0 1 -1
sum 315
Process 48444 exited with status = 0 (0x00000000)
(lldb) watchpoint set variable a->balance
error: Command requires a process which is currently stopped.
(lldb) breakpoint list
1: name = 'bump', locations = 1, resolved = 1, hit count = 0
```

每個中斷點都解析成功了。位址存在，符號存在，lldb 也在那裡寫入了一個 `BRK`。命中次數為零，是因為從來沒有任何指令擷取抵達那個位址。判定如下：

| 主張 | 判定 | 紀錄 |
|---|---|---|
| `calls` | refuted | 完整執行並以狀態 0 結束後，入口停止點 bump 0、classify 0、sum_balances 0 |
| `output` | confirmed | 四行輸出與結束狀態 0 |
| `arg-registers` | not-observed | 沒有停止點檢驗它，命中次數全為 0 |
| `field-offsets` | not-observed | 沒有停止點檢驗它 |
| `store-once` | not-observed | bump 中沒有停止點，所以監看點從未被設定 |
| `stride` | not-observed | sum_balances 中沒有停止點 |

要精確掌握這次推翻說的是什麼。原本的主張是：在這個程式中，`main` 呼叫了這三個函式。對這個建置與這次執行而言，它沒有；而測試框架檢查了執行確實完成，因為在結束之前命中次數為零，只能表示執行還沒走到那次呼叫。這項主張並沒有說這些函式是死碼，這次執行也沒有這麼說：它們被匯出了，其他目標檔可能會呼叫它們。其他四項主張既沒有被確認，也沒有被推翻。在這個建置中，結構的 `balance` 仍然位在偏移量 4，`-O2` 的 DWARF 也這麼說，但這次執行中沒有任何停止點讀取記憶體來顯示這一點。`not-observed` 保留了這個區別，而第 35 課會讓這個未知項保持開放，直到有某次執行真的觀察到它。

## 核心傾印

核心檔是寫到磁碟上的行程記憶體與暫存器，讓除錯器在程式消失之後，仍能讀取一個已停止的程式。Apple 的 `core(5)` 說「A small number of signals which cause abnormal termination of a process also cause a record of the process's in-core state to be written to disk」（少數會造成行程異常終止的訊號，也會讓行程在記憶體中的狀態紀錄被寫到磁碟），寫入 `/cores/core.pid`，「provided the terminated process had write permission in the directory, and the directory existed」（前提是被終止的行程對該目錄有寫入權限，而且該目錄存在）。在這台機器上，`sysctl` 回報 `kern.coredump: 1` 與 `kern.corefile: /cores/core.%P`，`/cores` 存在且模式為 `drwxrwxr-t root admin`，而 shell 的 `ulimit -c` 是 0。在你用 `ulimit -c unlimited` 提高限制，或用 `launchctl limit core unlimited` 在全系統提高限制之前，核心不會寫出任何核心檔。

lldb 不需要當機就能依需求寫出核心檔。在 `bump` 中斷點上：

```text
(lldb) process save-core --style stack account-O0-stack.core
Saving 49152 bytes of data for memory region at 0x16fdf4000

Modified-memory or stack-memory only corefile created.  This corefile may 
not show library/framework/app binaries on a different system, or when 
those binaries have been updated/modified. Copies are not included
in this corefile.  Use --style full to include all process memory.
```

這個檔案有 53,248 位元組。載入它時，需要二進位檔放在旁邊：

```text
(lldb) target create "./account-O0" --core "account-O0-stack.core"
(lldb) bt
* thread #1, stop reason = ESR_EC_BRK_AARCH64 (fault address: 0x0)
  * frame #0: 0x00000001000004bc account-O0`bump(a=0x000000016fdfe008, by=5) at account.c:13:19
    frame #1: 0x0000000100000640 account-O0`main at account.c:40:5
    frame #2: 0x000000019a949d54 dyld`start + 7184
(lldb) frame variable *a
(account) *a = (kind = 's', balance = 250, code = 9, rate = 1.25, label = "")
(lldb) frame variable a->label
(const char *) a->label = 0x0000000100000719 ""
```

回溯與整數欄位都完好無缺，因為它們位在核心檔所保存的堆疊上。`label` 印成空字串，但它的指標完好。指標 `0x100000719` 是正確的；它所指向的位元組，是可執行檔 `__TEXT` 節區段中的字面值 `"savings"`，而堆疊式的核心檔不包含那個節區段。指標是一項觀察。字串無從取得，而 lldb 不會捏造它。`--style full` 會納入所有行程記憶體，而在研究用的機器上，這個 34 KB 程式的完整核心檔有 2.1 GB，因為行程映射了共享快取。停止原因顯示 `ESR_EC_BRK_AARCH64`：核心檔記錄了中斷點所引發的 `BRK` 例外。

在 Linux 上，核心依照 `/proc/sys/kernel/core_pattern` 寫出核心檔，這是一個範本，`%p` 代表 PID，`%e` 代表指令名稱，`%s` 代表訊號，`%t` 代表時間，而開頭的 `|` 會把傾印用管線送給某個程式。systemd 發行版用這條管線交給 `systemd-coredump`，而 `coredumpctl list`、`info`、`dump` 與 `debug` 可以取回它所儲存的內容。`gdb prog core` 與 `lldb -c core prog` 都能開啟結果。

## gdb 與 lldb 並列對照

這兩個除錯器用不同的字眼做同樣的工作。測試框架中的 `COMMAND_MAP` 有 35 列，可用 `python3 code/main.py commands` 印出。這一課用到的有：

| 任務 | gdb | lldb | lldb 別名 |
|---|---|---|---|
| 在函式上中斷 | `break bump` | `breakpoint set -n bump` | `b bump` |
| 在某個模組中的位址上中斷 | `break *0x1000004f0` | `breakpoint set -a 0x1000004f0 -s account-O0` | |
| 在每個停止點執行指令 | `define hook-stop` ... `end` | `target stop-hook add -o '...'` | |
| 列出中斷點及命中次數 | `info breakpoints` | `breakpoint list` | `br l` |
| 監看變數的寫入 | `watch a->balance` | `watchpoint set variable a->balance` | `wa s v a->balance` |
| 列出監看點 | `info watchpoints` | `watchpoint list -v` | `wa l -v` |
| 讀取一個暫存器 | `p $x0` | `register read x0` | |
| 以字組讀取記憶體 | `x/8xw 0x16fdfe008` | `memory read -s4 -fx -c8 0x16fdfe008` | `x -s4 -fx -c8 0x16fdfe008` |
| 顯示引數 | `info args` | `frame variable --no-locals` | |
| 單步執行一道指令 | `stepi` | `thread step-inst` | `si` |
| 執行到函式返回 | `finish` | `thread step-out` | `finish` |
| 寫出核心檔 | `gcore core` | `process save-core --style stack core` | |
| 開啟核心檔 | `gdb account-O0 core` | `lldb -c core account-O0` | |

lldb 的 `p` 是 `dwim-print` 的別名，對一般變數它會走 `frame variable` 的路徑印出，其他情況則退回 `expression`。`v` 是 `frame variable`。在測試框架中請優先使用 `frame variable`：它讀取 DWARF 位置，從不在受除錯程式中執行程式碼。

2026-10-14 時的版本與授權。lldb 沿用 LLVM 的版本號，llvm.org 目前的發布是 2026-10-06 的 LLVM 23.1.3，採用 Apache License 2.0 with LLVM exceptions。Homebrew 以獨立的 formula `lldb` 提供它。這台機器上的 Command Line Tools 附帶 `lldb-1703.0.236.21`，這是 Apple 自己的編號，內嵌 Python 3.9.6，而 Apple 的 lldb 已經簽署好、可以除錯。GDB 18.1 於 2026-09-25 發布，授權為 GPL-3.0-or-later。它的發布說明列出了 Windows、`.gdb_index`、AArch64 `FPMR` 與 Python `gdb.Corefile` 的變更，沒有任何 Darwin 項目。直到 18.1，GDB 都沒有對 Apple silicon 行程的原生支援：一組 15 個修補的「Initial AArch64-Darwin support」系列於 2025 年 10 月發出，而在 2026 年 2 月，一位維護者列出了把它合併進去的路徑：先完成著作權轉讓與 BFD 修補。Homebrew 的 `gdb` formula 有 arm64 bottle，建置時偽裝成 `--target=x86_64-apple-darwin20`，而加入它們的 pull request 說「it is not possible to debug aarch64-darwin binaries via GDB」（無法透過 GDB 除錯 aarch64-darwin 二進位檔）。macOS 上任何非 Apple 的除錯器，也都需要一張自簽憑證與 `com.apple.security.cs.debugger` 權限（entitlement），否則 `task_for_pid` 會以「(os/kern) failure (0x5)」失敗。gdb 在這門課中的位置是 Linux：Debian stable 為 arm64 提供 gdb 16.3，而 `rr` 也在那裡。

## 追蹤：程式向核心要求了什麼

除錯器顯示的是程式在某個停止點的狀態。追蹤器顯示的是程式對系統造成的影響，而且不會讓程式停下太久。這些工具因作業系統而異。

| 工具 | 作業系統 | 版本 | 授權 | 它記錄什麼 |
|---|---|---|---|---|
| `strace` | Linux | 7.2，2026-08-18 | LGPL-2.1-or-later | 系統呼叫，含引數與回傳值 |
| `ltrace` | Linux | 0.7.3 為最後的 tarball，Debian 中為 git 快照 | GPL-2.0 | 動態函式庫呼叫 |
| `bpftrace` | Linux | v0.27.0，2026-09-10 | Apache-2.0 | 透過 eBPF 的核心與使用者探針 |
| `dtrace` 與 `dtruss` | macOS | macOS 26.2 中的 `Sun D 1.19` | CDDL，源自 Sun 的 OpenSolaris | D 探針；`dtruss` 印出系統呼叫 |

`dtruss` 在它的手冊中說「Since this uses DTrace, only users with root privileges can run this command」（因為它使用 DTrace，只有具 root 權限的使用者能執行這個指令）。Apple 的 `dtrace(1)` 補充說「With default System Integrity Protection settings, D programs are not permitted to access kernel address values or kernel memory contents」（在預設的 System Integrity Protection 設定下，D 程式不允許存取核心位址值或核心記憶體內容），而且在 SIP 下不允許破壞性動作。這一課沒有在這台機器上執行 `sudo dtruss ./account-O0`，因為測試框架不以 root 執行，課程把這一點記錄為未驗證。追蹤回答的問題與測試框架不同：「這次執行是否為每一行 `printf` 發出一次 `write`」是追蹤的問題，「在 `bump` 時 `x1` 是否存放 5」是除錯器的問題。兩者都只針對單次執行。

## 錄製與重播

`rr` 錄製一次執行，然後在 gdb 底下以確定性的方式重播，並支援反向執行：在你在意的值上設一個監看點，`reverse-cont` 就會倒著執行到那次寫入。這個專案這樣描述自己：「You record a failure once, then debug the recording, deterministically, as many times as you want」（你只要錄下一次失敗，就能以確定性的方式，愛除錯那份錄製幾次就幾次）。目前的發布是 2025-02-13 的 5.9.0，授權為 MIT，另含一段 BSD-2-Clause。它只支援 Linux。它需要硬體效能計數器來計算分支，所以它在 Linux 下可以跑在 Intel Nehalem 及之後的處理器、特定的 AMD Zen 核心，以及「certain AArch64 microarchitectures (e.g. ARM Neoverse N1 or the Apple Silicon M-series)」（特定的 AArch64 微架構，例如 ARM Neoverse N1 或 Apple Silicon M 系列）上。在虛擬機器中，這些計數器必須被虛擬化，而專案 wiki 說「No other virtualization on Mac does either」（Mac 上的其他虛擬化方案也都不支援），所以這台機器上的 Docker 與 Colima 無法執行它。Pernosco 是建立在 rr 錄製之上的商業服務。

gdb 有它自己的軟體錄製器。`record full` 記錄「a log of the process execution」（行程執行的日誌），預設上限為 200,000 道指令，而 `record btrace` 使用 Intel 分支追蹤，「does not record data」（不記錄資料）。這兩者在 lldb 中都沒有。在這台 macOS 機器上，測試框架儲存的逐字紀錄就是那份錄製：同一份計畫在同一個二進位檔上，會以同樣的順序產生同樣的停止點，而測試資料的測試會把這個順序釘住。

## 一次執行能證明什麼

一次執行證明的是一個建置上的一組輸入。C 標準把未定義行為定義為「behavior, upon use of a nonportable or erroneous program construct or of erroneous data, for which this document imposes no requirements」（在使用不可攜或錯誤的程式結構、或錯誤的資料時，本文件不施加任何要求的行為），所以一個讓有號 `int` 溢位的程式，可以合法地在 `-O0` 與 `-O2` 下印出不同的結果。第 36 課在 `percent_change` 溢位的格子上遇過這種情況。UBSan 把這個問題變成一個停止點：`-fsanitize=signed-integer-overflow -fsanitize-trap=undefined` 讓溢位「execute a trap instruction」（執行一道陷阱指令），在 lldb 中就成為一個附帶原因的停止點。

最佳化過的程式碼也會移動你想監看的東西。GDB 的手冊說「the optimizer has rearranged your code; the debugger shows you what is really there」（最佳化器重新安排了你的程式碼；除錯器顯示的是實際存在的東西），而一個被最佳化到不存在的變數，是「GDB never sees」（GDB 永遠看不到）的。GDB 把這種值印成 `<optimized out>`，而它的原始碼把這與 `<unavailable>` 區分開來：optimized out「does not actually exist in the program」（實際上不存在於程式中），unavailable 則「exists in the program (at the machine level), but GDB has no means to get to it」（存在於程式中〔在機器層級〕，但 GDB 沒有辦法取得它）。當程式計數器落在變數 DWARF 位置列表的每個範圍之外時，lldb 會印出 `<variable not available>`。對一個存放在暫存器中的區域變數設監看點永遠不會觸發，因為暫存器不是記憶體。上面的 `-O2` 執行展示了極端的情況：整個函式都被折疊掉了，而一個從未被設定之監看點的沉默，什麼也證明不了。

因此測試框架只寫三種紀錄，絕不寫第四種。檢驗了主張且一致的停止點是 `confirmed`。檢驗了它卻不一致的是 `refuted`。沒有任何停止點能檢驗的主張是 `not-observed`，附上原因，而中斷點的命中次數是那個原因的一部分。第 35 課的帳本會把前兩種接受為權威等級 `controlled-replay` 的 `observed` 紀錄，並把第三種保留為開放的未知項。

## 在 macOS 上只除錯你自己的建置

在 Apple silicon 上，連結器會替你簽署。Apple 的 `ld(1)` 對 `-adhoc_codesign` 的說明是：「The default for Apple Silicon binaries is to be ad-hoc codesigned.」（Apple Silicon 二進位檔的預設是 ad-hoc 程式碼簽署。）對測試資料執行 `codesign -dvvv account-O0` 會印出：

```text
Format=Mach-O thin (arm64)
CodeDirectory v=20400 size=387 flags=0x20002(adhoc,linker-signed) hashes=9+0 location=embedded
Signature=adhoc
TeamIdentifier=not set
```

`0x20002` 是 `CS_ADHOC`（`0x2`）加上 `CS_LINKER_SIGNED`（`0x20000`），在 Apple 的程式碼簽署標頭中描述為「Automatically signed by the linker」（由連結器自動簽署）。`codesign -d --entitlements -` 在可執行檔名稱之後什麼都沒印：這個二進位檔沒有任何權限。lldb 啟動了它、命中了每一個中斷點、設定了一個硬體監看點，並寫出一個核心檔，而當時 `DevToolsSecurity -status` 回報「Developer mode is currently disabled」，System Integrity Protection 也是啟用的。

有兩個權限控制誰可以除錯什麼，而它們分別位在兩側。`com.apple.security.cs.debugger` 屬於除錯器：「A Boolean value that indicates whether the app is a debugger and may attach to other processes or get task ports」（一個布林值，表示該 app 是否為除錯器，且可附加到其他行程或取得 task port）。Apple 的 `debugserver` 帶有它的私有形式，對 Command Line Tools 中的那份副本執行 `codesign -d --entitlements -`，會列出 `com.apple.private.cs.debugger`、`com.apple.private.set-exception-port`、`com.apple.private.thread-set-state` 與 `com.apple.private.logging.diagnostic`。`com.apple.security.get-task-allow` 屬於目標程式。Xcode 會把它注入除錯建置，在匯出時移除，而公證（notarization）會拒絕仍帶有它的二進位檔。Apple 的工程師說明了拒絕的規則：當目標啟用了強化執行環境（hardened runtime）且沒有 `get-task-allow` 時，task port 會被拒絕。單純的 `clang` 建置沒有強化，兩個條件都不會觸發。如果你曾用 `codesign --options runtime` 簽署某個測試資料，請在除錯之前用 `codesign -s - -f --entitlements get-task-allow.plist` 重新簽署。

還有三項事實為這一節作結。第一，在一個登入工作階段中第一次除錯時，你可能會看到「Developer Tools Access needs to take control of another process for debugging to continue」這個對話框；`sudo DevToolsSecurity -enable` 會讓 `admin` 或 `_developer` 群組的成員不必再額外輸入密碼。第二，除錯你自己的程式碼不需要停用 SIP。Apple 說「You don't need to disable SIP to run and debug apps from Xcode」（從 Xcode 執行與除錯 app 不需要停用 SIP），而 SIP 中唯一與除錯有關的元件，是 `csrutil enable --without debug` 所放寬的那一個，它針對的是別人的行程。第三，這個工作階段中的 Seatbelt 沙箱完全封鎖了 `task_for_pid`，而測試資料 `sandbox-O0.lldb.txt` 顯示了結果。無法啟動的執行是一項環境事實，測試框架就把它當成環境事實回報。

這一課的一切都適用於你自己編譯的程式。同樣的指令只有在另一個行程的擁有者選擇同意時，才能附加到那個行程上，而這裡沒有任何內容教你如何改變這一點。

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/42-dynamic-analysis-of-your-own-program
python3 code/main.py
npx tsx code/main.ts
```

輸出是一份涵蓋所有已儲存逐字紀錄的 JSON 報告。對每個建置，它列出中斷點及其解析狀態與命中次數、硬體監看點數量、每個停止點及其暫存器與引數、結束狀態、程式的輸出、lldb 印出的錯誤，以及各項主張連同判定與其背後的證據紀錄。它還加上核心檔的往返結果、Python API 的結果、沙箱失敗，以及這台機器上缺少哪些外部工具。

預期的形狀：

```json
{
  "program": "account.c",
  "variants": {
    "O0": {
      "binary": "account-O0",
      "breakpoints": {"1": {"spec": "name=bump", "address": "0x1000004bc", "resolved": true, "hits": 1}, "...": "..."},
      "hardwareWatchpoints": 4,
      "watchpoints": {"1": {"address": "0x16fdfe00c", "size": 4, "type": "m", "hits": [[250, 255]], "hitCount": 1}},
      "stops": [{"index": 0, "pc": "0x1000004bc", "function": "bump", "kind": "entry", "registers": {"x0": "0x16fdfe008", "x1": "0x5"}, "...": "..."}],
      "exitStatus": 0,
      "claims": [{"id": "arg-registers", "verdict": "confirmed", "confirmed": 5, "refuted": 0, "not-observed": 0, "...": "..."}],
      "evidence": [{"claim": "arg-registers", "verdict": "confirmed", "stop": 0, "observation": "bump: x0 = 0x16fdfe008 and a = 0x000000016fdfe008, x1 = 0x5 and by = 5"}]
    },
    "O2": {"stops": [], "claims": [{"id": "calls", "verdict": "refuted", "...": "..."}], "...": "..."}
  },
  "core": {"savedAt": {"function": "bump", "pc": "0x1000004bc"}, "labelString": "", "...": "..."},
  "types": {"python": "3.9.6", "size": 32, "...": "..."},
  "sandbox": {"stops": 0, "errors": ["process exited with status -1 (attach failed ((os/kern) invalid address))"]},
  "absentTools": ["bpftrace", "gdb", "llvm-objdump", "ltrace", "rr", "strace"]
}
```

依這個順序閱讀 `code/main.py`：

1. `Listing` 把 `llvm-objdump -d` 文字解析成函式與指令，而 `Function.conditional_branches()` 找出各分支及其目標與落空路徑。
2. `struct_layout()` 從 `llvm-dwarfdump` 文字讀取結構與成員項目。
3. `lift_condition()` 把一個條件分支轉成一個述詞，也就是第 34 課針對 `tbz`、`cbz` 與比較並分支形式的那一步。
4. `Plan.commands()` 從列表寫出 lldb 指令檔，`Plan.lldb_command()` 則是批次呼叫。
5. `parse_transcript()` 依序走過輸出，建出帶有暫存器、記憶體、變數與監看點值的 `Stop` 紀錄，外加中斷點表與結束狀態。
6. `claims_for()` 陳述八項主張，`evaluate()` 則用各個 `_check_*` 函式逐一停止點為它們評分。
7. `rollup()` 把紀錄化約成每項主張一個判定，其中 refuted 優先於 confirmed。
8. `capture()` 與 `capture_extras()` 產生了測試資料，而當 `clang` 與 `lldb` 能執行時，`live()` 會在全新的建置上重複整個循環。

另外還有四個指令。`python3 code/main.py plan O0` 印出某個建置的指令檔。`python3 code/main.py commands` 印出 gdb 與 lldb 的對照表。`python3 code/main.py tools` 回報哪些外部工具在 `PATH` 上。`python3 code/main.py live O0` 把 `account.c` 編譯到一個暫存目錄、從它全新的列表做規劃、執行 lldb，並拿那次執行為各項主張評分。在沙箱中，它會回報 lldb 無法啟動行程並附上錯誤，然後以 1 結束。

## 框架應用

依這個順序，在你自己的程式上使用這個測試框架。

1. 用 `-g` 與你將要出貨的最佳化等級建置它。把二進位檔、它的 dSYM 或 DWARF，以及 `llvm-objdump -d` 文字放在一起。
2. 在執行之前寫下主張。每一項都指名一個函式、一個暫存器或位址或偏移量、一個預期的值或邊，以及它出自哪一課或哪份文件。看過停止點之後才寫的主張，只是在描述那個停止點，什麼也沒檢驗。
3. 從列表產生計畫並閱讀它。其中每個位址都應該能追溯到列表中的某一行。如果某個中斷點找不到這樣的一行，就把它移除。
4. 以批次模式執行一次，保留逐字紀錄，並在其標頭中記下指令列與除錯器版本。逐字紀錄就是證據。判定是從它推導出來的，任何人都能重新推導。
5. 評分。在讀確認結果之前，先讀每一筆 `not-observed` 紀錄及其原因。這些原因會告訴你哪些主張需要另一組輸入、另一個建置，或另一個中斷點。
6. 用同樣的主張執行最佳化過的建置。在編譯器做了內聯的地方，預期會看到解析成功但命中為零的中斷點，並讓那些主張保持開放。
7. 把已確認與已推翻的紀錄餵進第 35 課的帳本，標為 `observed`、權威等級 `controlled-replay`，每個停止點一筆紀錄。把未觀察到的那些留作未知項，並附上中斷點命中次數。

## 互動實驗

### 實驗 A：手動讀一個停止點

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/42-dynamic-analysis-of-your-own-program/code
python3 -q
```

執行：

```python
from main import *
t = load_transcript("session-O0.lldb.txt")
s = t.stops[0]
hex(s.pc), s.function, s.reason, s.registers
[hex(w) for w in s.memory[:8]]
s.struct_pointer().fields
```

在執行第二行之前，先寫下你預期哪個字組存放 250，哪兩個字組存放 1.25。然後執行 `struct.unpack("<d", struct.pack("<II", s.memory[4], s.memory[5]))` 並比較。接著看 `t.stops[1].watch_hit` 與 `t.stops[1].pc`，並在 `account-O0.objdump.txt` 中找到那個位址：它是儲存指令的下一道指令。

### 實驗 B：分支及其後繼

```python
plan = make_plan("O0")
plan.branches()
classify = plan.listing.function("classify")
[lift_condition(classify, b, "a->balance")[0] for b in plan.branches()]
[(hex(s.pc), s.struct_pointer().field_int("balance")) for s in t.stops_in("classify")]
```

把每個邊停止點配對到它的入口停止點，並在看證據之前，先判斷述詞預測的是哪一個後繼。然後執行 `[e.to_dict() for e in evaluate(plan, t, struct_layout(open("fixtures/account-O0.dwarfdump.txt").read(), "account")) if e.claim.startswith("branch")]` 並比較。

### 實驗 C：從未停下的那次執行

```python
o2 = load_transcript("session-O2.lldb.txt")
len(o2.stops), o2.exit_status, o2.hits()
o2.errors[:3]
make_plan("O2").branches()
rollup(evaluate(make_plan("O2"), o2, struct_layout(open("fixtures/account-O2.dwarfdump.txt").read(), "account")))
```

用你自己的話解釋每一個 `not-observed`，然後開啟 `account-O2.objdump.txt`，找出 `main` 中取代那些呼叫的四個常數。接著用 `count_tags()` 數一數 `account-O2.dwarfdump.txt` 中的 `DW_TAG_inlined_subroutine`。

### 實驗 D：弄壞證據

```python
text = open("fixtures/session-O0.lldb.txt").read().replace("x1 = 0x0000000000000005", "x1 = 0x0000000000000006", 1)
broken = parse_transcript(text)
[e.to_dict() for e in evaluate(plan, broken, struct_layout(open("fixtures/account-O0.dwarfdump.txt").read(), "account")) if e.claim == "arg-registers"][:2]
```

只改一個暫存器，就會讓第一筆 `arg-registers` 紀錄變成 `refuted`，彙總結果也跟著變，而其他四個入口仍維持 `confirmed`。接著刪掉監看點停止點之前的 `old value: 250` 那一行，看著 `store-once` 掉成 `not-observed`。一個無法讓它失敗的評分器，根本不算在評分。

如果 lldb 能在你的 shell 中啟動行程，最後執行 `python3 main.py live O0` 與 `python3 main.py live O2`。堆疊位址會與測試資料不同。判定不應該不同。

## 練習實驗

為測試框架擴充一項關於 `sum_balances` 中迴圈的主張。

要求：

- 用 `conditional_branches()` 在 `-O0` 列表中找出 `sum_balances` 的迴圈回邊，並在迴圈標頭加一個中斷點。
- 加入一項主張：當 `count` = 3 時，標頭執行 `count + 1` 次，也就是第 33 課的回邊加上離開時的檢查。
- 擴充停止掛鉤或計畫，讓掛鉤在每個標頭停止點讀取迴圈計數器的堆疊槽位，並寫一個 `_check_loop()` 記錄計數器值的序列。
- 在一台 lldb 能啟動行程的機器上，用 `python3 main.py capture O0` 重新擷取逐字紀錄，然後重新執行測試組。在已提交的指令檔與新計畫一致之前，計畫測試會失敗，這正是那個測試的用意。
- 加一個測試：修改逐字紀錄中的一個計數器值，並斷言該主張會變成 `refuted`。

成功的標準是：報告依序顯示各標頭停止點及其計數器值，而 `-O2` 的執行讓新主張維持 `not-observed`，原因是迴圈被向量化或被折疊掉了。

## 課程產物

這一課附有 `outputs/skill-dynamic-analysis-of-your-own-program.md`。用它把你建置的程式、它的列表與一份靜態主張清單，轉成一份儲存下來的除錯器逐字紀錄，以及每項主張一個判定，並附上產生每個判定的停止點，以及每項仍為未觀察到之主張的原因。它適用於 Claude、Cursor、Codex、OpenClaw、Hermes，或任何會讀取 SKILL.md 的代理。

## 驗證成果

執行示範與確定性的測試組：

```bash
cd phases/13-tools-and-protocols/42-dynamic-analysis-of-your-own-program
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

測試組不需要 lldb 就能執行。它讀取的是一次性擷取到 `code/fixtures/` 的逐字紀錄。驗證應該證明：

- 列表解析器找到四個函式及其範圍，以及 `-O0` 下 `classify` 的兩個條件分支及其目標與落空路徑
- `tbz w8, #0x1f` 的提升結果是 `a->balance >= 0`，`subs` 加上 `b.le` 的提升結果是 `a->balance <= 200`
- `-O0` 下的 `main` 呼叫 `bump`、三次 `classify` 與 `sum_balances`，而 `-O2` 下的 `main` 只呼叫 `printf`
- x86-64 的 `j<cc>` 助憶符是條件式的，`jmp` 與 `callq` 則不是
- DWARF dump 產出一個 32 位元組的結構，成員位在 0、4、8、16 與 24
- `-O2` 的 DWARF 有四個子程式，內聯子程式項目為零，而 `nm` 仍然列出那三個函式
- 兩個建置的計畫都等於已提交的指令檔，而逐字紀錄的標頭記錄了執行它的 lldb 指令
- `-O0` 的逐字紀錄在預期的函式中有十一個停止點、結束狀態 0，以及四行輸出
- 掛鉤輸出被附到它之後的那個停止點，帶有 `x1` = 5、從 `x0` 開始的記憶體，以及 label 字串
- 中斷點表帶有解析狀態與命中次數 1、3、1、2、1、1、1
- 監看點是 `x0 + 4` 處 4 位元組、類型為 modify，命中一次，舊值 250、新值 255，並回報有四個硬體槽位
- `-O2` 的逐字紀錄有零個停止點、三個解析成功但命中為零的中斷點、沒有監看點，而每個沒用到的 `continue` 各有一個錯誤
- 沙箱中的啟動在任何停止點之前就以附加錯誤失敗
- 核心檔往返保留了回溯與 `balance` = 250，但失去了 `label` 背後的字串
- Python API 不需要行程就能讀出五個欄位、大小 32 與函式範圍
- 一份手寫的 x86-64 逐字紀錄可以用 `rdi`、`rsi` 與 `rip` 解析
- 在 `-O0` 下每項主張都得到確認，紀錄數分別為 5、11、3、2、1、1、1、1
- 分支證據指名了值、條件與邊
- 欄位偏移量證據透過 DWARF 佈局解碼各個字組
- 儲存與步幅證據帶有舊值與新值，以及三列的餘額
- `-O2` 的執行推翻了呼叫邊，並讓其他主張維持未觀察到
- 被修改的暫存器值會被推翻，被刪除的監看點命中會是未觀察到，而 refuted 在彙總中勝出
- 指令對照表的每一列都有 gdb 與 lldb 形式，而硬體表指名了四個 x86 除錯暫存器
- 示範會列出缺少的工具而不是失敗，而 live 模式會以名稱回報缺少的工具
- 圖的資料來自兩個工作階段，而網站模組嵌入的是相同的資料

## 生產環境的失敗模式

| 失敗 | 薄弱的報告怎麼說 | 測試框架必須證明什麼 |
|---|---|---|
| 解析成功但命中為零的中斷點 | 「這個函式有執行」或「這個函式是死碼」 | 一次帶結束狀態的完整執行、命中次數，以及只針對呼叫邊的 `refuted` 判定 |
| 在錯誤的停止點讀暫存器 | 「`classify` 裡的 `x1` = 5」 | 只在入口停止點比較宣告過的引數 |
| 不靠偏移量讀結構 | 一整欄十六進位字組 | 每個字組都對應到一個 `DW_AT_data_member_location`，並與 `frame variable` 比較 |
| 依助憶符為分支評分 | 「`tbz` 表示為負時成立」 | 從編碼提升出的述詞，以及在後繼處的停止點 |
| 對存放在暫存器中的區域變數設監看點 | 「沒有發生寫入」 | 監看點設在某個位址上且被命中，否則紀錄就是 `not-observed` |
| auto-continue 中斷點 | 一份乾淨、沒有任何停止點的逐字紀錄 | 一般中斷點、停止掛鉤與 continue 預算 |
| 沒有指定模組的位址中斷點 | `unresolved, hit count = 0` | 用 `-s MODULE`，讓列表位址解析成載入位址 |
| 第一個指令錯誤就終止批次 | 最後沒有 `breakpoint list` | `interpreter.stop-command-source-on-error false` |
| 把堆疊式核心檔當成完整記憶體來讀 | 把 `label = ""` 回報為程式的值 | 核心檔樣式、指標，以及它所指向的節區段 |
| 沙箱中的 shell | 「lldb 壞了」 | 把 `attach failed ((os/kern) invalid address)` 記錄為環境事實 |
| 沒有 `get-task-allow` 的強化目標 | 「macOS 禁止除錯」 | Apple 規則中的兩個條件，以及重新簽署你自己的二進位檔 |
| 評分後丟掉逐字紀錄 | 沒有來源的判定 | 逐字紀錄檔、它的指令列與除錯器版本 |

## 維運準則

從列表規劃停止點，以批次模式執行一次，保留逐字紀錄，並在每個能檢驗某項靜態主張的停止點為它評分。只根據停止點寫下 confirmed 或 refuted，寫 not-observed 時附上命中次數與原因，絕不讓一個解析成功的中斷點冒充一次執行。只除錯你自己做出來的建置。

## 延伸閱讀

- [LLDB Tutorial：指令文法、中斷點、監看點、停止掛鉤](https://lldb.llvm.org/use/tutorial.html)
- [lldb(1) 手冊頁：--batch、--one-line、--source、--core](https://lldb.llvm.org/man/lldb.html)
- [GDB to LLDB Command Map](https://lldb.llvm.org/use/map.html)
- [LLDB Python Reference：SBTarget、SBFrame、SBValue 與內嵌直譯器](https://lldb.llvm.org/use/python-reference.html)
- [LLDB Caveats：lldb 所連結的 Python 建置](https://lldb.llvm.org/resources/caveats.html)
- [LLVM 23.1.3 發布](https://github.com/llvm/llvm-project/releases/tag/llvmorg-23.1.3)
- [GDB 18.1 發布公告，2026-09-25](https://sourceware.org/pipermail/gdb-announce/2026/000150.html)
- [GDB 手冊：Process Record and Replay](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Process-Record-and-Replay.html)
- [GDB 手冊：Debugging Optimized Code](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Optimized-Code.html)
- [GDB wiki：Permissions on Darwin，為除錯器做程式碼簽署](https://sourceware.org/gdb/wiki/PermissionsDarwin)
- [gdb-patches：Initial AArch64-Darwin support 系列，2025 年 10 月](https://sourceware.org/pipermail/gdb-patches/2025-October/222196.html)
- [加入 arm64 bottle 的 Homebrew gdb formula pull request](https://github.com/Homebrew/homebrew-core/pull/209753)
- [ptrace(2)，Linux 手冊頁](https://man7.org/linux/man-pages/man2/ptrace.2.html)
- [lldb debugserver MachTask.mm：task_for_pid 與 task_set_exception_ports](https://github.com/llvm/llvm-project/blob/main/lldb/tools/debugserver/source/MacOSX/MachTask.mm)
- [Intel SDM 第 2 卷：INT n、INTO、INT3、INT1](https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html)
- [Intel SDM 第 3 卷：除錯暫存器 DR0 到 DR7（Debug, Branch Profile, TSC, and Resource Monitoring Features）](https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html)
- [Arm A64 ISA：BRK, Breakpoint instruction](https://developer.arm.com/documentation/ddi0602/latest/Base-Instructions/BRK--Breakpoint-instruction-)
- [Arm A64 ISA：TBZ, Test bit and branch if zero](https://developer.arm.com/documentation/ddi0602/latest/Base-Instructions/TBZ--Test-bit-and-branch-if-zero-)
- [Arm Architecture Reference Manual，D2.9 Watchpoint exceptions](https://developer.arm.com/documentation/ddi0487/latest/)
- [Apple ld(1)：-adhoc_codesign](https://keith.github.io/xcode-man-pages/ld.1.html)
- [Apple ld64 LinkEdit.hpp：CS_LINKER_SIGNED](https://github.com/apple-oss-distributions/ld64/blob/59a99ab60399c5e6c49e6945a9e1049c42b71135/src/ld/LinkEdit.hpp)
- [Apple：Debugging Tool Entitlement，com.apple.security.cs.debugger](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.debugger)
- [Apple：Hardened Runtime](https://developer.apple.com/documentation/security/hardened-runtime)
- [Apple：Resolving common notarization issues，get-task-allow 權限](https://developer.apple.com/documentation/security/resolving-common-notarization-issues)
- [Apple：Disabling and Enabling System Integrity Protection](https://developer.apple.com/documentation/security/disabling-and-enabling-system-integrity-protection)
- [Apple Developer Forums：debugserver may not get the taskport of a hardened process](https://developer.apple.com/forums/thread/127544)
- [Apple DevToolsSecurity(8)](https://keith.github.io/xcode-man-pages/DevToolsSecurity.8.html)
- [Apple core(5)](https://keith.github.io/xcode-man-pages/core.5.html)
- [Apple Technical Note TN2124：Mac OS X Debugging Magic，核心傾印](https://developer.apple.com/library/archive/technotes/tn2124/_index.html)
- [lldb `process save-core` 說明文字](https://github.com/llvm/llvm-project/pull/143126)
- [core(5)，Linux 手冊頁](https://man7.org/linux/man-pages/man5/core.5.html)
- [coredumpctl(1)](https://man7.org/linux/man-pages/man1/coredumpctl.1.html)
- [Apple dtrace(1)](https://keith.github.io/xcode-man-pages/dtrace.1.html)
- [Apple dtruss(1m)](https://keith.github.io/xcode-man-pages/dtruss.1m.html)
- [strace 發布](https://github.com/strace/strace/releases)
- [ltrace](https://ltrace.org/)
- [bpftrace CHANGELOG](https://github.com/bpftrace/bpftrace/blob/master/CHANGELOG.md)
- [rr 專案](https://rr-project.org/)
- [rr 5.9.0 發布](https://github.com/rr-debugger/rr/releases/tag/5.9.0)
- [rr wiki：Building And Installing，硬體與虛擬機器需求](https://github.com/rr-debugger/rr/wiki/Building-And-Installing)
- [Clang UndefinedBehaviorSanitizer](https://clang.llvm.org/docs/UndefinedBehaviorSanitizer.html)
- [ISO/IEC 9899:2024 工作草案 N3220，第 3.5 條 undefined behavior](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n3220.pdf)
- [DWARF Debugging Information Format Version 5](https://dwarfstd.org/doc/DWARF5.pdf)
- [Procedure Call Standard for the Arm 64-bit Architecture (AAPCS64)](https://github.com/ARM-software/abi-aa/blob/main/aapcs64/aapcs64.rst)
- [System V Application Binary Interface, AMD64 Architecture Processor Supplement](https://gitlab.com/x86-psABIs/x86-64-ABI)
