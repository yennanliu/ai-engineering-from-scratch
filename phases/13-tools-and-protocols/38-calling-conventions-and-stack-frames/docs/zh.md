# 呼叫慣例與堆疊框：System V、Windows x64 與 AArch64

> 反組譯結果告訴你一個函式讀了哪些暫存器。只有 ABI 能說明那些暫存器代表什麼，而 ABI 是由目的檔標頭決定的，所以這一課先讀標頭，再拿每一個暫存器去對照把它放在那裡的那條規則。

**類型：** 實作
**程式語言：** Python、TypeScript、C、x86-64 與 AArch64 組合語言
**先修單元：** 階段 13 · 32（從零打造 ELF）、階段 13 · 33（反組譯與控制流程）
**時間：** 約 140 分鐘

## 學習目標

- 從目的檔標頭選出呼叫慣例：ELF x86-64 是 System V psABI，COFF AMD64 是 Microsoft x64，ELF AArch64 是 AAPCS64，Mach-O arm64 是 Apple 的變體。
- 針對每一種 ABI，逐位元組解碼同一個函式的序言（prologue），並把每一個被保存的暫存器、返回位址與框指標，放到它相對於進入時堆疊指標的偏移上。
- 從函式「先讀後寫」的暫存器推斷它的參數暫存器，並從進入時堆疊指標上方的載入推斷堆疊參數槽位。
- 分辨 System V 彼此獨立的暫存器序列、Microsoft x64 的位置式槽位，以及 AAPCS64 的 NGRN 與 NSRN 計數器。
- 拿每一個推斷去對照原始碼簽章、規格中的規則，以及編譯器自己寫在 `.pdata`、`.xdata` 與 `.eh_frame` 裡的回溯展開資料。
- 比較 Ghidra、IDA、Binary Ninja、radare2、rizin 與 angr 如何命名與還原同樣的事實，並記下它們的輸出在哪裡跟原始碼不一致。

## 問題所在

你用 `-O2` 為 Linux x86-64 編譯了 `convention.c`，然後問 radare2 6.2.4 `eight_args` 有哪些參數。它回答了七個：`rdi`、`rsi`、`rdx`、`r8`、`r9`、`rsp+0x8` 與 `rsp+0x10`。C 原始碼有八個參數。這些位元組恰好讀了 `%rcx` 一次，就在 `leaq (%rdx,%rcx), %rax` 裡，而這個工具的變數還原沒有把只出現在位址裡的暫存器算進去。

接著你用 rizin 0.9.1 打開同一個檔案的 Windows 建置。它回報的慣例是 `amd64`，找到 `r8`、`rcx`、`rdx` 與三個堆疊槽位。這個目的檔是 COFF，所以慣例是 Microsoft x64，第四個暫存器參數是 `r9`，而且堆疊槽位有四個。兩個工具在同一份原始碼上漏掉的是不同的暫存器。

一份指令清單是一串指令。呼叫慣例則是一份活在指令清單之外的契約：哪些暫存器攜帶參數、被呼叫者必須保留哪些暫存器、返回位址與堆疊參數放在哪裡，以及呼叫者必須在堆疊指標上方留下什麼。這裡重要的契約由四份文件定義。System V AMD64 psABI（Version 1.0，建置日期 2025 年 3 月 12 日）第 3.2.1 到 3.2.3 節。Microsoft 的 x64 呼叫慣例、堆疊使用，以及 prolog 與 epilog 頁面（頁面日期從 2018-12-17 到 2025-03-19）。Arm AAPCS64 2025Q4 版（2026 年 1 月 23 日）第 6.1 到 6.9 節。Apple 的 arm64 平台說明。這一課讀這些規則，把它們套用到用三種方式編譯的同一個 C 檔，並打造一個分析器，把指令清單變成一份經過檢查的參數位置、被保存暫存器與框偏移清單。

```figure
re-38-three-frames
```

## 一個標頭決定規則手冊

`convention.c` 有十二個函式：`leaf_add`、`eight_args`、`mixed`、`by_value`、`big_ret`、`sum_varargs`、`keeps`，以及五個呼叫同樣形狀之 `extern` 函式的呼叫者。結構使用 `long long`，因為 `long` 在 MSVC 目標上是 4 個位元組，在其他目標上是 8 個位元組，而一個大小會變的結構，呼叫慣例也會跟著變。Apple clang 17.0.0 在這台機器上把它編譯了七次：`-target x86_64-unknown-linux-gnu`、`x86_64-pc-windows-msvc` 與 `aarch64-unknown-linux-gnu` 各在 `-O0` 與 `-O2`，以及 `arm64-apple-macos` 在 `-O2`。這裡沒有安裝任何 Linux 或 Windows 標頭檔，所以這個檔案自己宣告它需要的東西，只引入 clang 自己的 `stdarg.h` 與 `stddef.h`。

`code/main.py` 裡的 `describe_object()` 讀取 4 位元組的魔術數字與一個機器欄位，然後說出契約的名字：

| 標頭 | 欄位 | 值 | 規則手冊 |
|---|---|---|---|
| `7f 45 4c 46` ELF | 位於偏移 0x12 的 `e_machine` | 62 | System V AMD64 psABI |
| `64 86` COFF | 位於偏移 0 的 `Machine` | 0x8664 | Microsoft x64 |
| `7f 45 4c 46` ELF | `e_machine` | 183 | AAPCS64 |
| `cf fa ed fe` Mach-O 64 | 位於偏移 4 的 `cputype` | 0x0100000c | 帶 Apple 差異的 AAPCS64 |

三份契約在接下來這張表幾乎每一列上都意見不同。每個值都引自標頭列所指名的文件，而且每一個都有一個測試拿素材去檢查。

| 規則 | System V psABI | Microsoft x64 | AAPCS64 |
|---|---|---|---|
| 整數參數 | `%rdi %rsi %rdx %rcx %r8 %r9`，下一個空閒暫存器 | `RCX RDX R8 R9`，依位置 | `x0` 到 `x7`，依 NGRN |
| 浮點數參數 | `%xmm0` 到 `%xmm7`，下一個空閒暫存器 | `XMM0` 到 `XMM3`，依位置 | `v0` 到 `v7`，依 NSRN |
| 整數結果 | `%rax`，然後 `%rdx` | `RAX` | `x0`，然後 `x1` |
| 浮點數結果 | `%xmm0`，然後 `%xmm1` | `XMM0` | `v0` |
| 結果太大、放不進暫存器 | 位址放在 `%rdi` 傳入，「就像它是第一個參數」，並由 `%rax` 傳回 | 指標放在 `RCX`，參數右移，由 `RAX` 傳回 | 位址放在 `x8`，`x0` 到 `x7` 不受影響 |
| 被呼叫者保存 | `%rbp %rbx %r12` 到 `%r15` | `RBX RBP RDI RSI RSP R12` 到 `R15`、`XMM6` 到 `XMM15` | `r19` 到 `r29`、`SP`、`v8` 到 `v15` 的低 64 位元 |
| 進入時的第一個堆疊參數 | `8(%rsp)` | `40(%rsp)`，在 32 位元組的影子儲存區之上 | `0(sp)` |
| 堆疊指標下方 | 128 位元組的紅區 | 「被視為易變的」 | 沒有紅區（Apple：128 位元組） |
| 呼叫時的對齊 | 進入時 `(%rsp + 8)` 是 16 的倍數 | 在 prolog 與 epilog 之外保持 16 位元組對齊 | `SP mod 16 = 0` |
| 可變參數標記 | `%al` 存放所用向量暫存器數量的上界 | 浮點數在整數暫存器中重複一份 | 暫存器中沒有；Apple 使用 8 位元組的堆疊槽位 |

## System V：兩條獨立的暫存器序列與一塊紅區

psABI 3.2.3 把每個參數的每一個 eightbyte 分類為 INTEGER、SSE 或 MEMORY，然後從兩個互不干涉的清單分配暫存器。INTEGER 取「the next available register of the sequence %rdi, %rsi, %rdx, %rcx, %r8 and %r9」（序列 %rdi、%rsi、%rdx、%rcx、%r8 與 %r9 中下一個可用的暫存器）。SSE 取 `%xmm0` 到 `%xmm7`。「If there are no registers available for any eightbyte of an argument, the whole argument is passed on the stack」（只要一個參數有任何一個 eightbyte 沒有暫存器可用，整個參數就放在堆疊上傳遞），而記憶體參數「are pushed on the stack in reversed (right-to-left) order」（以相反〔由右到左〕的順序推入堆疊）。

`-O2` 的 `eight_args(a, b, c, d, e, f, g, h)` 有 27 個位元組：

```text
      10: 48 01 fe                     	addq	%rdi, %rsi
      13: 48 8d 04 0a                  	leaq	(%rdx,%rcx), %rax
      17: 48 01 f0                     	addq	%rsi, %rax
      1a: 4c 01 c0                     	addq	%r8, %rax
      1d: 4c 01 c8                     	addq	%r9, %rax
      20: 48 03 44 24 08               	addq	0x8(%rsp), %rax
      25: 48 03 44 24 10               	addq	0x10(%rsp), %rax
      2a: c3                           	retq
```

六個暫存器，然後在 `8(%rsp)` 與 `16(%rsp)` 有兩次載入。psABI 的圖 3.3 在以 `%rbp` 為框基底時，把「memory argument eightbyte 0」放在 `16(%rbp)`，也就是任何 push 之前、進入時的 `8(%rsp)`。`g` 在 8，`h` 在 16。

`mixed(int i, double d, long long l, float f)` 展示了那兩個清單。整數取 `%edi` 與 `%rsi`，也就是第一與第二個 INTEGER 暫存器。double 與 float 取 `%xmm0` 與 `%xmm1`，也就是第一與第二個 SSE 暫存器。第一道指令是 `cvtsi2sd %edi, %xmm2`，而 `%xmm2` 是函式先寫後讀的暫用暫存器。把 `cvtsi2sd` 的目的運算元當成讀取的分析器，會憑空多出第三個浮點數參數。radare2 正是這麼做的，把 `mixed` 回報成 `(double arg1, double arg2, double arg3)`，放在 `xmm0`、`xmm1`、`xmm2`。

`by_value(struct pair p)` 把一個 16 位元組的結構當成兩個 INTEGER eightbyte，放在 `%rdi` 與 `%rsi` 傳入，也用同樣的方式傳回：`leaq 0x1(%rdi), %rax; leaq -0x1(%rsi), %rdx; retq`。`big_ret(long long seed)` 傳回 32 個位元組，屬於 MEMORY 類別，而 psABI 說「the caller provides space for the return value and passes the address of this storage in %rdi as if it were the first argument」（呼叫者為傳回值提供空間，並把這塊儲存空間的位址放在 %rdi 傳入，就像它是第一個參數）。`seed` 移到 `%rsi`，而函式以 `movq %rdi, %rax` 開頭，因為「On return %rax will contain the address that has been passed in by the caller in %rdi」（返回時 %rax 會存放呼叫者在 %rdi 傳入的位址）。

紅區是 System V 的另一個招牌特徵。psABI 3.2.2：「The 128-byte area beyond the location pointed to by %rsp is considered to be reserved and shall not be modified by signal or interrupt handlers.」（%rsp 所指位置之外的 128 位元組區域被視為保留，訊號或中斷處理常式不得修改它。）在 `-O0` 下，`eight_args` 是 `pushq %rbp; movq %rsp, %rbp`，接著是六次寫入 `-0x8(%rbp)` 到 `-0x30(%rbp)`，沒有任何 `subq`。這些寫入位在堆疊指標下方 48 個位元組。`sum_varargs` 的 `-O2` 建置用 `subq $0x58, %rsp` 配置 88 個位元組，然後把暫存器保存區寫在 `-0x58(%rsp)` 往下到 `-0x80(%rsp)`：堆疊指標下方 128 個位元組，整塊紅區。用 `-mno-red-zone` 建置同一個檔案，`leaf_add` 就會多出一道 `pushq %rax` 與一道 `addq $0x8, %rsp`，把它 8 位元組的區域變數放在堆疊指標上方。

可變參數呼叫會多用一個暫存器。「%al is used as hidden argument to specify the number of vector registers used」（%al 被當成隱藏參數，用來指出所使用的向量暫存器數量），是一個 0 到 8 的上界。`call_varargs` 在 `-O2` 用 `xorl %eax, %eax` 設定它，在 `-O0` 用 `movb $0x0, %al`。`sum_varargs` 第一件事就是讀它：當沒有用到任何向量暫存器時，`testb %al, %al; je` 會跳過八道 `movaps %xmmN` 保存。

## Microsoft x64：位置、影子儲存區，沒有紅區

Microsoft 的規則是位置式的。「Integer arguments are passed in registers RCX, RDX, R8, and R9. Floating point arguments are passed in XMM0L, XMM1L, XMM2L, and XMM3L.」（整數參數放在暫存器 RCX、RDX、R8 與 R9 傳遞。浮點數參數放在 XMM0L、XMM1L、XMM2L 與 XMM3L 傳遞。）以及「Any floating-point and double-precision arguments in the first four parameters are passed in XMM0 - XMM3, depending on position.」（前四個參數中的任何浮點數與雙精度參數，依位置放在 XMM0 - XMM3 傳遞。）同一個 `mixed` 到達時是 `%ecx`、`%xmm1`、`%r8`、`%xmm3`：槽位 0 是 int，所以是 `RCX`；槽位 1 是 double，所以是 `XMM1`；槽位 3 是 float，所以是 `XMM3`。`XMM0` 與 `XMM2` 保持空著。

呼叫者還必須留出空間。「The caller must always allocate sufficient space to store four register parameters, even if the callee doesn't take that many parameters.」（呼叫者必須一律配置足以存放四個暫存器參數的空間，即使被呼叫者並沒有那麼多參數。）文件頁面稱它為影子儲存區（shadow store）或歸位位址（home addresses），而這四個槽位「effectively owned by the called function」（實際上歸被呼叫的函式所有）。進入時 `0(%rsp)` 是返回位址，`8(%rsp)` 到 `39(%rsp)` 是四個歸位槽，第一個堆疊參數在 `40(%rsp)`。`-O2` 的 `eight_args` 讀取 `0x28(%rsp)`、`0x30(%rsp)`、`0x38(%rsp)`、`0x40(%rsp)`：40、48、56、64。

呼叫者這一側把算術攤開來。`-O2` 的 `call8` 是 `subq $0x48, %rsp`，然後在 `movl $1, %ecx` 等指令之前，把 5、6、7、8 寫進 `0x20(%rsp)` 到 `0x38(%rsp)`。72 個位元組是 32 給影子儲存區、32 給四個堆疊參數，再加 8 讓返回位址落在 16 位元組邊界上。`call_varargs` 只有暫存器參數，仍然配置了 `subq $0x28, %rsp`：32 給影子儲存區、8 用於對齊。`keeps` 推入三個非易變暫存器（24 位元組），然後 `subq $0x20, %rsp`，讓 `ext` 在返回位址下方找到它的 32 位元組影子儲存區。

結構有它自己的規則。「Any argument that doesn't fit in 8 bytes, or isn't 1, 2, 4, or 8 bytes, must be passed by reference.」（任何放不進 8 個位元組，或不是 1、2、4、8 個位元組的參數，都必須以參考方式傳遞。）以及「16-byte arguments are passed by reference.」（16 位元組的參數以參考方式傳遞。）因此 `by_value` 在 `%rdx` 收到一個指向副本的指標，排在 `%rcx` 裡的隱藏結果指標之後：「the caller must allocate memory for the return value and pass a pointer to it as the first argument. The remaining arguments are then shifted one argument to the right.」（呼叫者必須為傳回值配置記憶體，並把指向它的指標當成第一個參數傳入。其餘參數則全部往右移一個位置。）`call_pair` 用 `movaps` 在 `0x20(%rsp)` 建立副本，傳入 `leaq 0x20(%rsp), %rdx`，用 `leaq 0x38(%rsp), %rcx` 傳入結果緩衝區，並從 `0x40(%rsp)` 讀回 `.b`。

這裡沒有紅區。「All memory beyond the current address of RSP is considered volatile: The OS, or a debugger, may overwrite this memory during a user debug session, or an interrupt handler.」（RSP 目前位址之外的所有記憶體都被視為易變的：作業系統或除錯器可能在使用者除錯工作階段中，或由中斷處理常式覆寫這塊記憶體。）`-O0` 的 `leaf_add` 需要 8 個位元組的區域變數，它在進入時用 `pushq %rax`、在 `retq` 之前用 `popq %rcx` 取得，兩道單位元組指令，取代一道 `subq` 與一道 `addq`。堆疊使用頁面定義了可以這麼做的葉函式：「A leaf function is one that does not require a function table entry. It can't make changes to any nonvolatile registers, including RSP」（葉函式是不需要函式表項目的函式。它不能更動任何非易變暫存器，包括 RSP）。

可變參數的被呼叫者會把暫存器歸位。「For vararg or unprototyped functions, any floating point values must be duplicated in the corresponding general-purpose register.」（對可變參數或沒有原型的函式，任何浮點數值都必須在對應的通用暫存器中重複一份。）`-O2` 的 `sum_varargs` 在一道 `pushq %rax` 之後，把 `%rdx`、`%r8`、`%r9` 存到 `0x18(%rsp)`、`0x20(%rsp)`、`0x28(%rsp)`，也就是進入偏移 16、24、32：第二、第三與第四個暫存器參數的歸位槽。它的 `va_list` 是 `leaq 0x18(%rsp), %rax`，也就是 `%rdx` 的歸位槽，第一個未具名參數。

## AAPCS64，以及 Apple 改了什麼

AAPCS64 6.8.2 用兩個計數器走過一串規則。C.9：整數型參數「is copied to the least significant bits in x[NGRN]」（被複製到 x[NGRN] 的最低有效位元），然後 NGRN 遞增。C.1 對浮點數參數用 NSRN 做同樣的事。C.12：一個最多 `8 - NGRN` 個雙字組（double-word）的複合型別「copied into consecutive general-purpose registers」（被複製到連續的通用暫存器）。C.13 在某個參數放上堆疊之後設定「The NGRN is set to 8」（NGRN 被設為 8），所以之後再也不會回到暫存器。`eight_args` 使用 `x0` 到 `x7`，完全不碰堆疊。`mixed` 是 `w0`、`d0`、`x1`、`s1`。`by_value` 的輸入與輸出都是 `x0` 與 `x1`。

6.9 說，一個原本會放在暫存器傳遞的結果「is returned in the same registers」（由同樣的暫存器傳回），否則「The address of the memory block shall be passed as an additional argument to the function in x8」（記憶體區塊的位址應當作額外參數放在 x8 傳給函式）。`big_ret` 寫入 `str x0, [x8]`、`stur q0, [x8, #0x8]`、`str x9, [x8, #0x18]`，而且從不寫 `x0`。`call_big` 設定 `mov x8, sp`，而 `seed` 留在 `x0`，因為 6.9 補充「there is no requirement for the callee to preserve the value stored in x8」（不要求被呼叫者保留存放在 x8 的值），而且 `x8` 不是參數暫存器之一。

6.1.1：「A subroutine invocation must preserve the contents of the registers r19-r29 and SP.」（一次副程式呼叫必須保留暫存器 r19-r29 與 SP 的內容。）6.4.5.2：在公開介面上「SP mod 16 = 0」。堆疊是完全遞減式（full-descending）的，而且「No thread is permitted to access (for reading or for writing) the inactive region」（任何執行緒都不得存取〔讀取或寫入〕非作用區域）——也就是堆疊指標下方那一塊，所以 Linux 的 `-O0` `leaf_add` 為了 8 個位元組的區域變數發出 `sub sp, sp, #0x10`，而 System V 在這裡用的是紅區。

6.4.6 定義了框記錄（frame record）：「a frame record of two 64-bit values on the stack ... The lowest addressed double-word shall point to the previous frame record and the highest addressed double-word shall contain the value passed in LR on entry to the current function.」（堆疊上由兩個 64 位元值組成的框記錄……位址最低的雙字組應指向前一個框記錄，位址最高的雙字組應存放進入目前函式時 LR 中傳入的值。）以及「The location of the frame record within a stack frame is not specified.」（框記錄在堆疊框中的位置並未規定。）clang 在這一個檔案裡就展示了兩種位置。Linux 上 `-O2` 的 `keeps` 用 `stp x29, x30, [sp, #-0x30]!; mov x29, sp` 把記錄放在底部。同一個函式在 `-O0` 用 `sub sp, sp, #0x20; stp x29, x30, [sp, #0x10]; add x29, sp, #0x10` 把它放在頂部。

Apple 的 arm64 說明保留了暫存器與對齊，改變了框、紅區與可變參數呼叫。「The frame pointer register (x29) must always address a valid frame record. Some functions, such as leaf functions or tail calls, may opt not to create an entry in this list.」（框指標暫存器〔x29〕必須一律指向一個有效的框記錄。有些函式，例如葉函式或尾呼叫，可以選擇不在這個串列中建立項目。）Apple 建置的 `keeps` 先保存 `x22, x21, x20, x19`，再把記錄放在頂部：`stp x29, x30, [sp, #0x20]; add x29, sp, #0x20`。「The platforms reserve register x18. Don't use this register.」（這些平台保留暫存器 x18。不要使用這個暫存器。）「The ARM64 red zone consists of the 128 bytes immediately below the stack pointer」（ARM64 的紅區由緊鄰堆疊指標下方的 128 個位元組構成），然而 clang 對 `-O0` 的葉函式仍然發出 `sub sp, sp, #0x10`，所以編譯器預設不使用它。可變參數被分配「to the appropriate number of 8-byte stack slots」（到適當數量的 8 位元組堆疊槽位），而且「the type va_list is an alias for char*」（型別 va_list 是 char* 的別名）。Apple 上的 `call_varargs` 把 10、20、30 存到 `[sp]`、`[sp, #8]`、`[sp, #0x10]`，只傳入 `w0`；Linux 建置則傳入 `w1`、`w2`、`w3`，並用 `b extva` 做尾呼叫。Apple 的 `sum_varargs` 讀取 `add x8, sp, #0x10`，也就是呼叫者的堆疊指標，當作它的 `va_list`；Linux 的 `sum_varargs` 則把 `x1` 到 `x7` 與 `q0` 到 `q7` 存進一個 224 位元組的框，並用一組 `mov x8, #-0x38; movk x8, #0xff80, lsl #32` 把結構欄位 `__gr_offs` 初始化為 -56、`__vr_offs` 初始化為 -128。

符號也不一樣。Mach-O 為每個 C 符號加上 `_` 前綴，所以指令清單顯示的是 `_keeps`，而第一個函式出現在私有標籤 `ltmp0` 之下。分析器透過符號表為標籤重新命名。

## 手工解碼一段序言，三次

`keeps(int n)` 在迴圈中呼叫 `ext(i)`，並在呼叫之間保住 `n`、`i` 與 `acc`，所以每一種 ABI 都必須保存暫存器。讀讀每個目標 `-O2` 建置的開頭幾個位元組。

System V，4 個位元組：

1. `55` 是 `push r64`，暫存器編號在低三位元：`50 + 5`，`%rbp`。深度 8，`%rbp` 保存在進入偏移 -8。
2. `41 56`：`41` 是設了 `B` 的 REX，`56` 是 `50 + 6`。REX.B 把 6 擴充為 14：`pushq %r14` 在 -16。
3. `53` 是 `50 + 3`：`pushq %rbx` 在 -24。

三次 push 是 24 個位元組。返回位址再加 8，32 是 16 的倍數，所以迴圈裡的 `callq ext` 不需要 `subq` 就已對齊。這裡沒有 `movq %rsp, %rbp`，所以這個建置沒有框指標。函式本體把 `%rbp` 當成存放 `acc` 的被呼叫者保存暫存器（`xorl %ebp, %ebp`、`addl %eax, %ebp`）。結語（epilogue）是鏡像：`5b 41 5e 5d c3`。

Microsoft x64，7 個位元組：

1. `56` 是 `pushq %rsi`，在 -8。`57` 是 `pushq %rdi`，在 -16。`53` 是 `pushq %rbx`，在 -24。三個在這裡都是非易變的，而 `RDI` 與 `RSI` 在 System V 下是參數暫存器。
2. `48 83 ec 20`：REX.W，操作碼 `83 /5` 搭配 8 位元立即值，ModRM `ec` 是 `11 101 100`：`subq $0x20, %rsp`。深度 56。

56 加上返回位址是 64，已對齊。那 32 個位元組就是欠 `ext` 的影子儲存區。epilog 頁面只允許「an add RSP,constant or lea RSP,constant[FPReg], followed by a series of zero or more 8-byte register pops and a return or a jmp」（一道 add RSP,constant 或 lea RSP,constant[FPReg]，接著零或多道 8 位元組的暫存器 pop，再接一道 return 或 jmp），而位元組是 `48 83 c4 20 5b 5f 5e c3`。

AArch64，16 個位元組分成四個字組，小端序：

1. `a9bd7bfd` 是前索引（pre-index）的 `stp`。位元 31:30 的 `10` 選 64 位元暫存器，位元 25:23 的 `011` 選前索引，位元 22 為 0 代表儲存。位於位元 21:15 的 imm7 是 `1111010`，也就是 -6，乘以 8：-48。位於 14:10 的 Rt2 是 30，位於 9:5 的 Rn 是 31（`sp`），位於 4:0 的 Rt 是 29。`stp x29, x30, [sp, #-0x30]!`：堆疊指標下降 48，`x29` 放到 -48，`x30` 放到 -40。
2. `f9000bf5` 是帶無號 12 位元偏移、以 8 縮放的 `str`：位於 21:10 的 imm12 是 2，Rn 是 `sp`，Rt 是 21。`str x21, [sp, #0x10]`，進入偏移 -32。
3. `910003fd` 是立即值形式的 `add`：imm12 為 0，Rn 是 `sp`，Rd 是 29。`mov x29, sp`：框指標指向位於 -48 的記錄。
4. `a9024ff4` 是帶有號偏移的 `stp`：imm7 是 4，縮放為 32。Rt2 是 19，Rt 是 20。`stp x20, x19, [sp, #0x20]`：`x20` 在 -16，`x19` 在 -8。

這個框是 48 個位元組：`x29` 在 0，`x30` 在 8，`x21` 在 16，24 處有 8 個位元組的填補，`x20` 在 32，`x19` 在 40。記錄中最低的字組指向前一個記錄，下一個字組存放 LR，正如 6.4.6 所要求。`cmp w0, #0x1` 夾在第一次與第二次儲存之間；排程器把它移進了序言，而分析器容許堆疊操作之間出現比較或算術指令。

## 編譯器把同樣的事實寫了兩次

解析序言是一種推導。編譯器還會為回溯展開器（unwinder）發出第二種推導，而這兩者必須一致。

在 Windows 上，第二種推導是 `.pdata` 與 `.xdata`。不加 `-fno-asynchronous-unwind-tables` 建置 `-O2` 目的檔，`llvm-objdump -h` 會顯示 0x34 位元組的 `.xdata` 與 0x48 位元組的 `.pdata`。0x48 是 72，也就是六個 12 位元組的 `RUNTIME_FUNCTION` 項目，每個各有三筆 `IMAGE_REL_AMD64_ADDR32NB` 重定位。這六個是 `sum_varargs`、`keeps`、`call8`、`call_varargs`、`call_pair` 與 `call_big`。另外六個函式是葉函式，而例外處理頁面說：「If the search doesn't find a function table entry, the code is assumed to be part of a leaf function, and RSP directly addresses the return pointer.」（如果搜尋找不到函式表項目，就假設該程式碼屬於某個葉函式，而 RSP 直接指向返回指標。）

`keeps` 的 `.xdata` 位元組是 `01 07 04 00 07 32 03 30 02 70 01 60`。`UNWIND_INFO` 以 3 位元的 Version 與 5 位元的 Flags 開頭：版本 1，沒有旗標。SizeOfProlog 是 7，CountOfCodes 是 4，FrameRegister 與 FrameOffset 是 0。每個 `UNWIND_CODE` 是一個 prolog 中的偏移，加上一個操作碼與資訊的位元組。`07 32`：在偏移 7，op 2 是 `UWOP_ALLOC_SMALL`，info 3 代表 `3 * 8 + 8 = 32` 個位元組。`03 30`：op 0 是 `UWOP_PUSH_NONVOL`，暫存器 3 是 `rbx`。`02 70`：`rdi`。`01 60`：`rsi`。這些代碼以執行順序的反序存放，它們指名的三次 push 與 32 位元組配置，跟位元組 `56 57 53 48 83 ec 20` 完全相同。`sum_varargs` 的項目是 `01 01 01 00 01 02 00 00`：1 位元組的 prolog 與一個代碼，8 位元組的 `UWOP_ALLOC_SMALL`。回溯展開器就是這樣看待 `pushq %rax`：一次配置，因為 `%rax` 是易變的，沒有任何東西被保存。

在 Linux 上，第二種推導是 `.eh_frame`，由 psABI 4.2.4 定義、DWARF 5 第 6.4 節編碼。對可重定位目的檔執行 `llvm-dwarfdump --eh-frame`，會為每個函式印出一個 FDE，並解析 `R_X86_64_PC32` 重定位，所以位址範圍可以直接使用。對 `keeps` 而言：

```text
  DW_CFA_def_cfa_offset: +16
  DW_CFA_def_cfa_offset: +24
  DW_CFA_def_cfa_offset: +32
  DW_CFA_offset: RBX -32
  DW_CFA_offset: R14 -24
  DW_CFA_offset: RBP -16
```

CFA 是呼叫之前的堆疊指標，比進入時的堆疊指標高 8，所以 `RBP -16` 是進入偏移 -8，`R14 -24` 是 -16，`RBX -32` 是 -24，而最深的 CFA 偏移 32 就是 24 位元組的框加上返回位址。`keeps` 的 AArch64 FDE 寫著 `DW_CFA_def_cfa: W29 +48`，以及 `W29 -48`、`W30 -40`、`W21 -32`、`W20 -16`、`W19 -8`。在那裡 CFA 就是進入時的堆疊指標本身，所以這些偏移不需轉換就是框偏移，而且在框記錄存活期間，CFA 是以 `x29` 定義的。`eh_frame_cross_check()` 對兩個目的檔的全部 12 個 FDE 執行這項比較。有一個項目需要特別處理：System V 下的 `call8` 在本體中途推入兩個傳出參數，所以它最深的 CFA 偏移是 32，而它序言的框是 8，因此檢查比較的是本體到達的最深堆疊指標 24，再加上 8。

## 這些工具怎麼稱呼它

這個領域的每個工具都有一個描述呼叫慣例的資料結構，以及一道把慣例指派給函式的分析。名稱不同，缺口也不同。封閉原始碼的工具依它們的文件描述；開放原始碼的工具則實際在素材上執行過，輸出擷取下來放在目的檔旁邊。

**Ghidra 12.1.4（Apache-2.0）。** 規則存放在編譯器規格檔 `.cspec` 中，跟 SLEIGH 語言放在一起。`x86-64-gcc.cspec` 宣告了一個名為 `__stdcall` 的 `<default_proto>`，註明「Derived from System V Application Binary Interface AMD64 Architecture Processor Supplement April 2016」，帶有 `XMM0_Qa` 到 `XMM7_Qa` 與 `RDI, RSI, RDX, RCX, R8, R9` 的 `<pentry>` 清單、一個位於偏移 8 的堆疊項目、一條處理 16 位元組以內型別的 `join_dual_class` 規則、輸出 `XMM0_Qa, XMM1_Qa, RAX, RDX`，其餘則用 `hidden_return`。`x86-64-win.cspec` 宣告 `__fastcall`，用四個 `<group>` 元素把 `XMM0_Qa` 與 `RCX`、`XMM1_Qa` 與 `RDX` 等等配對，這就是位置式規則；它還有一個位於偏移 40 的堆疊項目、針對 3、5、6 或 7 位元組結構的 `convert_to_ptr`，註解寫著「only structs of size 8,16,32,64 bits can be packed to register」、列出 `RBX RBP RDI RSI RSP R12` 到 `R15` 與 `XMM6` 到 `XMM15` 的 `unaffected`，以及堆疊 8 到 39 的 `localrange`，也就是影子儲存區。`AARCH64.cspec` 宣告 `__cdecl`，其第一個項目是帶 `storage="hiddenret"` 的 `x8`，接著是 `q0` 到 `q7` 與 `x0` 到 `x7`、針對 17 位元組以上結構的 `convert_to_ptr`，以及包含 `x8` 的 `killedbycall`，註解寫著「indirect result location register, which is not reflected in the pentry list」。反編譯器的最後一個階段叫做「Establish Function's Prototype」；分析器叫做「Call Convention ID」與「Decompiler Parameter ID」；程式選項「Prototype Evaluation」決定預設模型。

**IDA Pro 與 IDA Free（Hex-Rays，商業軟體；目前版本 9.4，build 9.4.260714）。** 函式型別是透過 SetType 設定的一份 C 宣告，而「IDA will use the type information to comment the disassembly with the information about function arguments.」（IDA 會利用型別資訊，在反組譯結果上註記函式參數的資訊。）沒有任何標準慣例會產生的位置，用 IDA 自己的慣例來寫：`int __usercall func@<ebx>(int x, int y@<esi>)` 把結果放在 `EBX`、把 `y` 放在 `ESI`，而 `@<^12.4>` 以偏移與大小指名一個堆疊位置。`__userpurge` 相同，只是由被呼叫者清理堆疊。同一頁還列出表示被破壞集合的 `__spoils`，以及 `__hidden`、`__return_ptr` 與 `__struct_ptr`，用來表示這一課手工還原的那些隱含參數。反編譯器的「Decompile as call」動作接受針對單一指令的 `__usercall` 原型。IDA Free 只支援 x86 與 x86-64。

**Binary Ninja 6.0「Krypton」（Vector 35，商業軟體，另有能反編譯 x86、x86_64、ARMv7 與 AArch64 的 Free 版）。** 一個 `Platform`「contains all information related to the execution environment of the binary, mainly the calling conventions used, the operating system, and the architecture」（包含與二進位檔執行環境相關的所有資訊，主要是所用的呼叫慣例、作業系統與架構），清單中包括 `linux-x86_64`、`windows-x86_64`、`linux-aarch64` 與 `mac-aarch64`，每一個都有一個 `default_calling_convention`。一個 `CallingConvention` 有 `int_arg_regs`、`float_arg_regs`、`callee_saved_regs`、`caller_saved_regs`、`int_return_reg`、`high_int_return_reg`、`float_return_reg`，以及兩個直接編碼了本課這些差異的旗標：`arg_regs_share_index`，「When True, the Nth argument consumes the Nth slot of both the integer and float register lists regardless of its type」（為 True 時，第 N 個參數不論型別，都會同時占用整數與浮點數暫存器清單的第 N 個槽位），以及 `stack_reserved_for_arg_regs`，「the shadow/home space used by the Windows x64 calling convention」（Windows x64 呼叫慣例所用的影子／歸位空間）。`eligible_for_heuristics`、`required_arg_regs` 與 `required_clobbered_regs` 驅動它的啟發式慣例偵測。平台型別是放在 `types/platform/` 下的 C 標頭檔，每個平台名稱一個。

**radare2 6.2.4（LGPL-3.0，本課實際執行）。** `afcl` 列出架構外掛所知道的慣例：x86-64 是 `amd64 amd64syscall dlang golang golang_abi0 ms p9 reg swift`，AArch64 是 `arm64 dlang golang p9 reg swift`。`afc` 回報目前函式的慣例，`afcr` 印出 `cc.amd64.arg0: rdi` 到 `arg5: r9` 以及 `ret0: rax`，而這些設定檔是名為 `cc-ARCH-BITS.sdb` 的 SDB 檔案。radare2 為 ELF 目的檔選了 `amd64`、為 COFF 目的檔選了 `ms`，這個區分是正確的。`afv` 列出參數與變數，`afs` 印出簽章。在 Linux 的 `-O2` 目的檔上，`afv` 為 `eight_args` 找到七個參數，漏掉了 `rcx`；在 Windows 目的檔上，它找到 `rcx, rdx, r8` 與四個堆疊槽位，漏掉了 `r9`。兩個漏掉的暫存器都只出現在 `lea` 裡。對 `mixed`，它在 Linux 上回報 `double arg1 @ xmm0, arg2 @ xmm1, arg3 @ xmm2`，在 Windows 上完全沒有參數。在 AArch64 上，它為 `eight_args` 找到 `x0` 到 `x7`，而對 `big_ret` 列出 `x0` 與 `double arg2 @ d1`，但這個函式實際讀的是 `x8`，並把一個常數載入 `q1`。每個 `afs` 簽章都以 `void` 開頭，因為它不推斷傳回型別。在 `-O0` 下，每個參數都會存進框裡，`afv` 找到了 `eight_args` 的全部八個參數，那對堆疊參數是 `rbp+0x10` 與 `rbp+0x18`。

**rizin 0.9.1（LGPL-3.0，本課實際執行）與 Cutter 2.5.0。** `afcl` 列出 `amd64 amd64syscall ms reg swift`。`afc` 對 COFF 目的檔回傳 `amd64`，所以 Microsoft 設定檔是存在的，只是沒有依檔案格式被選上。`afi` 在 Linux 上為 `eight_args` 列出七個參數，同樣沒有 `rcx`；在 Windows 上則是 `r8, rcx, rdx` 與三個堆疊槽位，沒有 `r9`，也沒有位於 `0x40` 的槽位。`afv` 不存在；列出指令是 `afvl`。Cutter 是建立在 rizin 之上的圖形化前端。

**angr 10.0.3（BSD-2，本課實際執行）。** 先 `CFGFast` 再 `CompleteCallingConventions(recover_variables=True)`，會依二進位檔格式把 `function.calling_convention` 設為 `SimCCSystemVAMD64`、`SimCCMicrosoftAMD64` 或 `SimCCAArch64`，並把 `function.prototype` 設為一個簽章。它在三個目標上都還原了 `eight_args` 的全部八個參數，把 x86-64 上 `big_ret` 的隱藏指標還原為 `(BOT*, long long) -> BOT*`，把 Windows `by_value` 的參考傳遞結構還原為 `(BOT*, BOT*) -> BOT*`，並把 System V 的可變參數 `sum_varargs` 還原為 `(long long, ...)`。它的缺口跟 radare2 不同：`mixed` 在 System V 與 AArch64 上回來的是 `(long long, long long, double, float)`，暫存器對了、順序錯了，因為它先印整數清單再印浮點數清單；AArch64 的 `big_ret` 回來的是 `(long long) -> double`，所以漏掉了 `x8` 慣例，還把向量儲存誤讀成結果；而 AArch64 的 `sum_varargs` 回來時帶著 16 個參數，也就是整個暫存器保存區。

**其他工具。** Hopper 6.6.0 是 macOS 與 Linux 上的商業反組譯器與反編譯器；這一課沒有執行它，也沒有記錄它如何處理呼叫慣例。lldb 1703 與 gdb 用 `frame info` 與 `register read` 顯示執行中的框，那是第 42 課對同樣這些偏移的動態視角。Compiler Explorer 從原始碼並排顯示三份指令清單，是你去位元組裡找某條規則之前，最快確認它的方法。

| 概念 | Ghidra | IDA | Binary Ninja | radare2 / rizin | angr | 本課 |
|---|---|---|---|---|---|---|
| 慣例物件 | `.cspec` 中的 `prototype` | 函式型別中的呼叫慣例關鍵字 | `Platform` 上的 `CallingConvention` | `afc` 名稱、`cc-ARCH-BITS.sdb` | `SimCC` 子類別 | `expected_locations(abi, name)` |
| 每個目標的預設值 | 每個 cspec 的 `<default_proto>` | 編譯器設定 | `Platform.default_calling_convention` | `afc=`、`anal.cc` | 依格式 | `describe_object()` |
| 參數暫存器 | `<pentry>` 清單，位置式用 `<group>` | `__usercall` 中的 `@<reg>` | `int_arg_regs`、`float_arg_regs`、`arg_regs_share_index` | `cc.NAME.argN` | `ARG_REGS`、`FP_ARG_REGS` | `INT_ARG_REGS`、`FLOAT_ARG_REGS` |
| 影子儲存區 | 堆疊 8 到 39 的 `localrange` | 隱含 | `stack_reserved_for_arg_regs` | `cc.ms.argn=stack` | `STACKARG_SP_DIFF` | `STACK_ARG_BASE[WIN64] = 40` |
| 隱藏結果指標 | `hidden_return`、`storage="hiddenret"` | `__return_ptr`、`__hidden` | 傳回型別對 `int_return_reg` 而言太大 | 未建模 | `BOT*` 第一個參數 | `HIDDEN_RETURN_REG` |
| 被呼叫者保存 | `<unaffected>` | `__spoils` 列出的是相反的集合 | `callee_saved_regs` | 設定檔 | `CALLEE_CLEANUP` 與架構 | `CALLEE_SAVED` |
| 把慣例指派給函式 | 「Call Convention ID」分析器、「Establish Function's Prototype」 | 使用者或型別函式庫 | 以 `required_arg_regs` 做啟發式偵測 | `afc`、`afva`、`aaft` | `CallingConventionAnalysis` | 先讀後寫，加上規則手冊 |

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/38-calling-conventions-and-stack-frames
python3 code/main.py
npx tsx code/main.ts
```

輸出是一份 JSON 報告。對七個目的檔中的每一個，它指出格式、機器與 ABI；對十二個函式中的每一個，它給出序言位元組、被保存暫存器及其進入偏移、框大小、框指標、參數暫存器、堆疊參數偏移、溢出存放（spill）、傳回暫存器或隱藏指標、各次呼叫時的深度，以及呼叫者的傳出暫存器與儲存。每個函式最後都附上它的檢查：規則、從簽章得出的預期值、從位元組觀察到的值，以及兩者是否一致。報告以兩項回溯展開交叉檢查與工具擷取結果作結。在 84 次函式分析中，共執行 489 項檢查，489 項全部一致。

預期的形狀：

```json
{
  "objects": {
    "convention-x86_64-windows-O2": {
      "format": "COFF", "machine": "AMD64", "abi": "Microsoft x64", "checks": "73/73 agree",
      "functions": {
        "keeps": {
          "prologue": ["56  pushq %rsi", "57  pushq %rdi", "53  pushq %rbx", "48 83 ec 20  subq $0x20, %rsp"],
          "frameBytes": 56,
          "savedRegisters": [{"register": "rsi", "entryOffset": -8}, {"register": "rdi", "entryOffset": -16}, {"register": "rbx", "entryOffset": -24}],
          "parameterRegisters": ["rcx"],
          "returnRegisters": ["rax"],
          "calls": [{"callee": "ext", "depth": 56}],
          "checks": [{"rule": "Microsoft x64: the caller must always allocate ...", "expected": "at least 32 bytes ...", "observed": [56], "agree": true}, "..."]
        }
      }
    }
  },
  "sehCrossCheck": ["..."],
  "ehFrameCrossCheck": {"...": "..."}
}
```

依這個順序閱讀 `code/main.py`：

1. `describe_object()` 讀取 ELF、COFF 或 Mach-O 標頭與符號表，傳回 ABI 與函式清單。
2. `parse_listing()` 把 `llvm-objdump -d -r` 的文字切分成各個函式，保留每次呼叫與跳躍的重定位目標，並用對應語法的標記去除註解：AT&T 用 `#`，AArch64 用 `//` 與 `;`，因為在 AArch64 裡 `#` 是立即值的前綴。
3. `effect_x86()` 與 `effect_arm()` 把一道指令轉成讀取、位址讀取、寫入、載入、儲存，以及堆疊指標的變化量。AT&T 的最後一個運算元是目的；AArch64 的第一個運算元是目的，除了儲存、比較與分支之外。`lea` 讀取一個位址，什麼也不載入。`mov`、`cvtsi2sd`、`setcc` 以及清零慣用法 `xor r, r` 的目的運算元只算寫入。一次呼叫會寫入整個易變集合。前索引的儲存在存取之前移動 `sp`，後索引的載入則在存取之後移動它。
4. `analyze_function()` 把函式本體走過一次，直到第一道 `ret` 或尾跳躍為止。它追蹤堆疊指標相對於進入值往下的深度，所以記憶體運算元 `disp(%rsp)` 位於進入偏移 `disp - depth`，`disp(%rbp)` 則位於 `frame_pointer + disp`。它記錄先讀後寫的參數類暫存器、位於 ABI 第一個堆疊參數偏移或其上方的載入、把參數暫存器存進框的儲存、對目前堆疊指標下方的存取，以及每次呼叫時的深度。
5. `_return_registers()` 在某個結果暫存器於離開前的最後一次存取是寫入時，保留它。作為資料運算元的讀取會淘汰這個候選；作為位址基底的讀取則不會，這正是 Microsoft x64 下 `big_ret` 裡的 `rax` 得以存活的原因：在那裡，`movq %rcx, %rax` 之後接著的是透過 `(%rax)` 的儲存。
6. `expected_locations()` 把三本規則手冊套用到一個 C 簽章上：System V 帶 eightbyte 類別的兩個清單、Microsoft 帶參考傳遞結構的位置式槽位，以及 AAPCS64 的計數器，對超過 16 位元組的結果使用 `x8`。
7. `run_checks()` 比較這兩者，並加上框規則：寫入過的被呼叫者保存暫存器必須被保存；每次呼叫時 `(rsp + 8) % 16 == 0` 或 `sp % 16 == 0`；每次 Microsoft 呼叫都有 32 個位元組的影子空間；在 Microsoft 與 AAPCS64 下不得存取堆疊指標下方，在 System V 下最多 128 個位元組；以及結語必須是序言的鏡像，堆疊指標回到它的進入值。
8. `seh_cross_check()` 與 `eh_frame_cross_check()` 讀取不加 `-fno-asynchronous-unwind-tables` 建置之目的檔的回溯展開資料，並拿它跟序言解析做比較。

另外還有三個指令。`python3 code/main.py analyze convention-x86_64-windows-O2 keeps` 印出單一函式。`python3 code/main.py object FILE` 印出標頭的判定。`python3 code/main.py seh` 印出每個具備 `UNWIND_INFO` 之函式的解碼結果。

## 框架應用

在你自己建置的新目的檔上，依這個順序使用分析器。

1. 執行 `python3 code/main.py object FILE.o`，記下它指名的 ABI。如果標頭跟你的建置指令不一致，就停下來；其中一個是錯的。
2. 在目的檔旁擷取 `llvm-objdump -d -r FILE.o`，然後執行分析。先讀序言位元組與被保存暫存器，再看其他東西，並拿框大小去比對那些 push 與 `sub`。
3. 拿參數暫存器與堆疊偏移去對照你的原始碼簽章。簽章解釋不了的暫存器，要嘛是隱藏指標、可變參數標記，要嘛是被分析器誤認為參數的暫用暫存器。最後這種情況是效果表的錯誤。用一條針對那道指令的通用規則來修正它。
4. 讀那些不一致的檢查（如果有的話）。每一項都指出它所依據的規則，所以第一個要檢查的是規則，然後是位元組，最後才是分析器。
5. 當目的檔有回溯展開資料時，執行交叉檢查。兩種彼此一致的推導，是這一課能產出的最強證據。
6. 當安裝了其他工具時，用確切的指令擷取它的輸出並比較。一致的地方，你就有三種推導。不同的地方，你就有一個具體的暫存器與一道具體的指令要去看，而那就是第 35 課的一項發現。

## 互動實驗

### 實驗 A：一道指令，三種效果

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/38-calling-conventions-and-stack-frames/code
python3 -q
```

執行：

```python
from main import *
effect(Instruction(0, "48 8d 04 0a", "leaq", "(%rdx,%rcx), %rax"), SYSV)
effect(Instruction(0, "f2 0f 2a d7", "cvtsi2sd", "%edi, %xmm2"), SYSV)
effect(Instruction(0, "a9bd7bfd", "stp", "x29, x30, [sp, #-0x30]!"), AAPCS64)
```

在每次呼叫之前，先寫下你預期的讀取、位址讀取、寫入與堆疊變化量。然後把 `[sp, #-0x30]!` 改成搭配 `ldp` 的 `[sp], #0x30`，看著變化量從 `sp_delta` 移到 `post_sp_delta`。

### 實驗 B：keeps 的框

```python
info, listing = load_fixture("convention-aarch64-linux-O2")
keeps = analyze_function("keeps", listing["keeps"], info.abi)
keeps.saved
keeps.frame_pointer
[c.to_dict() for c in frame_cells(keeps)]
```

拿這些偏移跟上面的手工解碼做比較。接著載入 `convention-arm64-macos-O2`，執行同樣這三行；記錄移到了 -16，下方有四個暫存器。再載入 `convention-x86_64-linux-O2-fp`，讀 `keeps` 的 `saved`：框指標回來了，還多了一道 `pushq %rax`，它唯一的工作是讓呼叫時的 `(rsp + 8)` 成為 16 的倍數。

### 實驗 C：mixed 上的先讀後寫

```python
info, listing = load_fixture("convention-x86_64-linux-O2")
mixed = analyze_function("mixed", listing["mixed"], info.abi)
mixed.param_registers
mixed.return_registers
expected_locations(SYSV, "mixed")["parameters"]
expected_locations(WIN64, "mixed")["parameters"]
```

System V 的清單是 `rdi, xmm0, rsi, xmm1`，Microsoft 的清單是 `rcx, xmm1, r8, xmm3`。現在載入 Windows 目的檔，再執行一次前三行。然後打開 Linux 目的檔的 radare2 擷取結果，找到 `[afv mixed]`：三個 double。找出解釋第三個 double 的那道指令。

### 實驗 D：回溯展開器的第二意見

```python
for row in seh_cross_check():
    print(row["function"], row["sizeOfProlog"], row["unwindPushes"], row["unwindAllocBytes"], row["agree"])
for row in eh_frame_cross_check("convention-x86_64-linux-O2-eh"):
    print(row["function"], row["cfiSaved"], row["cfiMaxOffset"], row["deepestStack"], row["agree"])
```

在 SEH 表中找到 `sum_varargs` 的 `pushq %rax`，並解釋為什麼回溯展開代碼把它記錄成一次配置。接著在 `.eh_frame` 表中找到 `call8`，並解釋那個 32。

## 練習實驗

加入第四個目標與第四本規則手冊。

要求：

- 用 `-target x86_64-apple-macos -O2` 編譯 `convention.c` 並擷取它的指令清單。擴充 `describe_object()`，讀取 Mach-O 的 `cputype` 0x01000007，並把它對應到 System V psABI（Apple 在 x86-64 上遵循它），同時處理 `_` 符號前綴。
- 檢查每個函式都通過 System V 的檢查。記下你在序言中發現的那一個差異：Darwin 在每個最佳化等級都保留框指標。
- 加入 Linux x86-64 目的檔的 `-fstack-protector-strong` 建置。擴充序言掃描，把從 `%fs:0x28` 載入 canary 以及在區域變數下方的那次儲存記錄成一個 `canary` 格，並把 `ret` 之前的比較記錄成守護結語的檢查。
- 加入一個測試，當 canary 儲存被算成溢出存放的參數時就失敗。
- 在執行分析器之前，先手工畫出 `with_canary` 這類程式碼的框，並把這張圖放在測試旁邊。

成功的標準是：`python3 code/main.py` 回報新目的檔時每項檢查都一致，而受保護函式的框格顯示 canary 位在區域變數與被保存暫存器之間。

## 課程產物

這一課附有 `outputs/skill-calling-conventions-and-stack-frames.md`。用它把你建置的目的檔、它的指令清單與 C 簽章，轉成參數位置、框配置、傳回暫存器，並拿每一個推斷去對照它所依據的規則，以及編譯器的回溯展開資料。它要求先取得標頭的 ABI 判定，禁止把 `cvtsi2sd` 或 `xor r, r` 的目的運算元當成讀取，並以第一個不一致之處作結。

## 驗證成果

執行示範與決定性的測試套件：

```bash
cd phases/13-tools-and-protocols/38-calling-conventions-and-stack-frames
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

驗證應該證明：

- 七個目的檔的 ELF、COFF 與 Mach-O 標頭指名 System V、Microsoft x64、AAPCS64 與 Apple arm64
- 每個目的檔的符號表都列出同樣的十二個函式，Mach-O 的 `_` 前綴與 `ltmp0` 標籤都已解析
- 指令清單解析器把 `ext` 保留為呼叫目標，並完整保留 `#-0x30` 這類 AArch64 立即值
- `leaq (%rdx,%rcx), %rax` 讀取兩個位址暫存器，什麼也不載入；`xorl %eax, %eax` 與 `cvtsi2sd` 只有寫入；前索引的 `stp` 在儲存之前移動 `sp`，後索引的 `ldp` 在載入之後移動
- `-O2` 的 `keeps` 在 System V 上是 `55 41 56 53`，24 位元組的框、沒有框指標；在 Microsoft x64 上是 `56 57 53 48 83 ec 20`，56 位元組的框；在 AArch64 上第一個字組是 `a9bd7bfd`，記錄位於 -48
- Apple 建置把記錄放在 -16，位於四個被保存暫存器之上
- Linux 上每個函式在 `-O0` 都有框指標、在 `-O2` 都沒有，而 `-fno-omit-frame-pointer` 會把它帶回來，外加一次對齊用的 push
- `-O0` 的葉函式在 System V 下使用 8 個位元組的紅區，在 Microsoft x64 下使用 `pushq %rax`，在 AAPCS64 下使用 `sub sp, sp, #0x10`；`-mno-red-zone` 會移除紅區的使用
- 每個結語都是其序言的鏡像，堆疊指標回到進入值
- `eight_args` 在兩個最佳化等級下，分別讀取六個暫存器與槽位 8、16，四個暫存器與槽位 40 到 64，或 `x0` 到 `x7`
- `mixed` 在 System V 下是 `rdi, xmm0, rsi, xmm1`，在 Microsoft x64 下是 `rcx, xmm1, r8, xmm3`，兩者的結果都在 `xmm0`
- 16 位元組結構在 System V 與 AAPCS64 下以兩個暫存器傳遞，在 Microsoft x64 下則以參考方式、排在隱藏指標之後傳遞
- 32 位元組結構透過 `rdi`、`rcx` 或 `x8` 傳回
- 可變參數的被呼叫者讀取 `%al`、把 `rdx, r8, r9` 歸位到 16、24、32、保存 `x1` 到 `x7` 與 `q0` 到 `q7`，或在 Apple 上讀取呼叫者的堆疊指標
- 呼叫者設定預期的暫存器，把 7 與 8 存到 0 與 8，或把 5 到 8 存到 32 到 56，為可變參數呼叫把 `%al` 清零，並把結果緩衝區位址放在 `rdi`、`rcx` 或 `x8` 傳入
- 全部 489 項檢查都與其規則一致
- 六個 `UNWIND_INFO` 項目與序言解析相符，葉函式則沒有
- 24 個 FDE 與被保存暫存器偏移及最深堆疊指標相符
- 工具擷取記錄了 radare2 的 `amd64` 與 `ms`、rizin 在 COFF 目的檔上的 `amd64`、漏掉的 `rcx`、那三個 double，以及 angr 的原型
- 內嵌在網站模組中的圖表資料等於分析器的輸出

## 生產環境的失敗模式

| 失敗 | 薄弱的工具回報什麼 | 分析必須證明什麼 |
|---|---|---|
| COFF 目的檔被當成 System V 來讀 | 把函式從未讀取的 `rdi` 與 `rsi` 當成參數 | 標頭寫的是 0x8664；慣例是 Microsoft x64 |
| 只在 `lea` 裡讀取的暫存器 | 一個八參數函式只有七個參數 | 基底與索引暫存器都是讀取 |
| `cvtsi2sd` 的目的運算元被算成讀取 | 在 `xmm2` 多出第三個 double 參數 | 對 `xmm2` 的第一次寫入就是寫入；`mixed` 只有兩個 SSE 參數 |
| 位置式槽位被當成序列來讀 | 在 Windows 上把 `xmm0` 指名為 double 參數 | 槽位 1 是 `XMM1`，槽位 3 是 `XMM3` |
| 把 `push rbp` 當成框指標 | 在一個把 `rbp` 當累加器的 `-O2` 函式裡看到框指標 | 只有 push 之後的 `mov %rsp, %rbp` 才會建立框指標 |
| 從進入時的堆疊指標量測紅區 | 「堆疊指標下方」216 個位元組 | 在 88 位元組的 `sub` 之後，目前堆疊指標下方 128 個位元組 |
| 把影子儲存區當成區域變數 | 堆疊參數在 8 到 32 | Microsoft 的堆疊參數從 40 開始 |
| 把 `lea` 當成載入 | 可變參數被呼叫者裡有一個位於 `0x60(%rsp)` 的堆疊參數 | `lea` 計算的是 `overflow_arg_area`；它什麼也不載入 |
| 把隱藏指標當成一般參數 | `big_ret(void *, long long)` | 這個指標被用來寫入，並被複製到 `rax`、`rax`，或留在 `x8` |
| 拿最深的 CFA 跟序言的框比較 | 在一個推入傳出參數的呼叫者上出現不一致 | 跟本體到達的最深堆疊指標比較 |
| 從 ISA 斷定慣例 | 對 COFF 目的檔給出 `amd64` | 格式決定規則手冊，然後 ISA 決定暫存器 |
| 信任單一工具給出的原型 | 三個 double，或十六個可變參數 | 原始碼簽章或第二種推導必須一致 |

## 維運準則

在讀第一道指令之前先讀標頭，並指名規則手冊。把每一個被保存暫存器與每一個參數，放到相對於進入時堆疊指標的偏移上，並拿它去對照把它放在那裡的規則，以及編譯器為同一個框寫下的回溯展開資料。在位元組或原始碼確認之前，把工具給的原型當成一項主張看待。

## 延伸閱讀

- [System V Application Binary Interface, AMD64 Architecture Processor Supplement, Version 1.0（第 3.2.1 到 3.2.3 節、4.2.4 節）](https://gitlab.com/x86-psABIs/x86-64-ABI)
- [Microsoft x64 呼叫慣例](https://learn.microsoft.com/en-us/cpp/build/x64-calling-convention)
- [Microsoft x64 堆疊使用](https://learn.microsoft.com/en-us/cpp/build/stack-usage)
- [Microsoft x64 prolog 與 epilog](https://learn.microsoft.com/en-us/cpp/build/prolog-and-epilog)
- [Microsoft x64 例外處理：RUNTIME_FUNCTION、UNWIND_INFO、UNWIND_CODE](https://learn.microsoft.com/en-us/cpp/build/exception-handling-x64)
- [Procedure Call Standard for the Arm 64-bit Architecture (AAPCS64)，2025Q4 版](https://github.com/ARM-software/abi-aa/blob/main/aapcs64/aapcs64.rst)
- [Apple: Writing ARM64 code for Apple platforms](https://developer.apple.com/documentation/xcode/writing-arm64-code-for-apple-platforms)
- [DWARF Debugging Information Format Version 5，第 6.4 節 Call Frame Information](https://dwarfstd.org/doc/DWARF5.pdf)
- [Clang 驅動程式的框指標預設值，`CommonArgs.cpp` 中的 `useFramePointerForTargetByDefault`](https://github.com/llvm/llvm-project/blob/main/clang/lib/Driver/ToolChains/CommonArgs.cpp)
- [Clang 命令列參考：`-fomit-frame-pointer`、`-momit-leaf-frame-pointer`](https://clang.llvm.org/docs/ClangCommandLineReference.html)
- [Fedora 38 變更：預設啟用框指標](https://fedoraproject.org/wiki/Changes/fno-omit-frame-pointer)
- [Ubuntu 24.04：預設啟用框指標的效能工程](https://ubuntu.com/blog/ubuntu-performance-engineering-with-frame-pointers-by-default)
- [Ghidra 編譯器規格：`x86-64-gcc.cspec`](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Processors/x86/data/languages/x86-64-gcc.cspec)
- [Ghidra 編譯器規格：`x86-64-win.cspec`](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Processors/x86/data/languages/x86-64-win.cspec)
- [Ghidra 編譯器規格：`AARCH64.cspec`](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Processors/AARCH64/data/languages/AARCH64.cspec)
- [Hex-Rays：SetType 與 `__usercall` 慣例](https://docs.hex-rays.com/ida-actions/settype)
- [Hex-Rays：Decompile as call](https://docs.hex-rays.com/ida-actions/hx_userdefinedcall)
- [Binary Ninja API 6.0：`callingconvention` 模組](https://api.binary.ninja/binaryninja.callingconvention-module.html)
- [Binary Ninja API 6.0：`platform` 模組](https://api.binary.ninja/binaryninja.platform-module.html)
- [Binary Ninja 使用者文件：平台型別](https://docs.binary.ninja/guide/types/platformtypes.html)
- [The Official Radare2 Book：呼叫慣例](https://book.rada.re/analysis/calling_conventions.html)
- [The Official Radare2 Book：程式碼分析](https://book.rada.re/analysis/code_analysis.html)
- [angr 文件：反編譯器分析階段，包括呼叫慣例還原](https://docs.angr.io/en/latest/analyses/decompiler.html)
- [radare2 6.2.4 版本發布](https://github.com/radareorg/radare2/releases/tag/6.2.4)
- [rizin 0.9.1 版本發布](https://github.com/rizinorg/rizin/releases/tag/v0.9.1)
