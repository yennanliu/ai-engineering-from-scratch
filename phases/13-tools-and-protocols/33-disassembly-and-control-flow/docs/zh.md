# 反組譯與控制流程：從位元組到一張可以核對的圖

> 一份反組譯清單，是在主張哪些位元組是指令；這一課要做出用來核對這項主張的解碼器與圖。

**類型：** 實作
**程式語言：** Python, TypeScript, C, x86-64 assembly
**先修單元：** 階段 13 · 32（從零寫 ELF 讀取器）
**時間：** 約 150 分鐘

## 學習目標

- 依照 Intel SDM 第 2 卷第 2 章的規則，解碼 ledger fixtures 裡用到的 x86-64 指令子集。
- 在每個 fixture 建置的每一道指令上，拿 `llvm-objdump -d` 證明解碼器正確。
- 在同一批位元組上執行線性掃描與遞迴下降，並說明各自錯在哪裡。
- 把指令切成基本區塊，並建出邊帶有型別的控制流程圖。
- 用 Cooper、Harvey 與 Kennedy 的迭代演算法計算直接支配者，並從回邊找出迴圈。
- 從指向跳躍表的重定位項目，還原間接跳躍的目標。

## 問題所在

你在 `-O0` 下編譯了 `ledger.c`，然後問一個代理 `grade` 做了什麼。代理呼叫了一個反組譯器，讀了清單，回答說這個函式以 `jmpq *%rax` 結束，目標未知。接著它寫出只有一行 `return 0` 的虛擬碼。

你用 `llvm-objdump -d` 打開同一個目的檔，看到跳躍之後有四個區塊，分別存入 4、3、2 與 1。清單裡一直都有它們。只是清單裡沒有任何東西說明執行如何抵達它們，所以工具把它們當成了死碼。

一份清單只回答一個問題：哪些位元組構成哪一道指令。它不會告訴你哪些指令會執行、以什麼順序、從哪裡過來。要回答這些問題，你還需要三個結構：控制流程能抵達的位元組、基本區塊，以及區塊之間的邊。

rea 6.5.0 沒有自己的反組譯器。做深入分析時，它的 README 要你自備 Ghidra、Hopper 或 IDA。做離線檢查時，rea 也可以呼叫你自己安裝的 GNU objdump 或 Rizin。它的呼叫圖在未解析的目標處停下：「Callers/callees contain only resolved functions.... Targetless computed flow remains unknown.」（呼叫者／被呼叫者只包含已解析的函式……沒有目標的計算型流程仍為未知。）這一課要做的，就是產生那些事實的部分，好讓你在工具回報它們時能做出判斷。

```figure
re-33-sweep-vs-descent
```

## 指令格式的每個欄位都有一條規則

Intel SDM 第 2 卷的 Figure 2-1 給出每道指令的位元組順序。最前面是選用的前綴，然後是一到三個操作碼位元組，接著是選用的 ModRM 位元組與選用的 SIB 位元組。之後是 0、1、2 或 4 個位元組的位移量，再來是 0、1、2 或 4 個位元組的立即值。整道指令最多 15 個位元組（SDM 2.3.11）。AMD APM 第 3 卷第 1 章的 1.1 到 1.7 節用更少的篇幅描述同一個格式，很適合拿來交叉核對。

每個欄位都決定了下一個欄位的意義。因此解碼器就是一串小決策，而每個決策背後都有手冊裡的一句話。

### 前綴分成四組

SDM 2.1.1 列出舊式前綴。第 1 組是 `F0` lock，以及重複前綴 `F2` 與 `F3`。第 2 組是六個段覆寫（`2E` 是 `%cs`）以及分支提示。第 3 組是 `66`，運算元大小覆寫。第 4 組是 `67`，位址大小覆寫。

手冊說每組可以各用一個前綴。編譯器產生的卻更多。`ledger-x86_64-O0.o` 在偏移 `0xf2` 處的對齊填充是 `66 66 66 66 66 2e 0f 1f 84 00 00 00 00 00`，連續五個 `66`。`llvm-objdump` 把它印成 `nopw %cs:(%rax,%rax)`，你做的解碼器也一樣。解碼器會收集它看到的每個前綴位元組，之後再判斷哪些才有作用。

`66` 還有第二個工作。對 SSE 指令來說，它是用來選擇操作碼的強制前綴，所以 `66 0f ef c0` 是 `pxor %xmm0, %xmm0`，而不是什麼 16 位元的東西。`F3 0f 6f` 是 `movdqu`。解碼器會先查強制前綴與第二個操作碼位元組這一對。只有在那一對查不到項目時，`66` 才代表 16 位元運算元。

### REX 加了四個位元，而且必須緊鄰操作碼

SDM 2.2.1 把 REX 定義為 `40` 到 `4F` 之間的一個位元組，形狀是 `0100WRXB`。`W` 選擇 64 位元運算元。`R` 延伸 ModRM 的 reg 欄位。`X` 延伸 SIB 的 index 欄位。`B` 延伸 ModRM 的 r/m 欄位、SIB 的 base 欄位，或操作碼位元組裡的暫存器（Table 2-4）。REX 必須緊接在操作碼或跳脫位元組之前，後面跟著舊式前綴的 REX 會被忽略。

在 `48 89 e5` 中，位元組 `48` 是設了 `W` 的 REX。操作碼 `89` 是 `MOV r/m, r`，ModRM `e5` 選擇把 `%rsp` 放進 `%rbp`。拿掉 REX，同樣的位元組就是 `movl %esp, %ebp`。

REX 也會改變位元組暫存器的名稱。只要有任何 REX，編碼 4 到 7 選到的就是 `%spl`、`%bpl`、`%sil` 與 `%dil`，而不是 `%ah`、`%ch`、`%dh` 與 `%bh`。解碼器因此保留兩張表。

### 操作碼分布在兩張對照表裡

單位元組操作碼是常見情況。`0F` 跳脫到雙位元組對照表，而 `0F 38` 或 `0F 3A` 跳脫到三位元組對照表，這些 fixtures 從來沒用到（SDM 2.1.2）。有些操作碼把 ModRM 的 reg 欄位當成另外三個操作碼位元，手冊寫作 `/digit`。`83 /7` 是帶 8 位元立即值的 `cmp`，`83 /5` 是 `sub`，`FF /4` 是間接 `jmp`。

`code/main.py` 裡的解碼器涵蓋四個 fixture 目的檔裡的操作碼，再加上幾個相鄰的。清單包括八種算術形式、`mov`、`lea`、`movslq`、`movzbl`、`imul`、位移指令、`test` 與 `idiv`。接著是 `push`、`pop`、`call`、`ret`、十六種條件跳躍、多位元組 `nop`，以及五個 SSE2 操作碼。其他任何操作碼都會引發 `DecodeError`，並附上位址與原因。會亂猜的解碼器，比會停下來的解碼器更糟。

### ModRM 與 SIB 選擇運算元

SDM 2.1.3 把 ModRM 拆成 `mod`（位元 7:6）、`reg`（5:3）與 `r/m`（2:0）。`mod = 11` 代表 r/m 是暫存器。`mod = 00`、`01` 與 `10` 代表記憶體，分別是沒有位移量、8 位元位移量，或 32 位元位移量。`r/m = 100` 代表後面跟著一個 SIB 位元組。SIB 拆成 `scale`（7:6）、`index`（5:3）與 `base`（2:0），index 為 `100` 代表沒有 index 暫存器。

Table 2-2 裡有兩個特殊列在 64 位元模式下很重要。`mod = 00` 加上 `r/m = 101` 不是 `(%rbp)`，而是相對於下一道指令的 32 位元位移量（SDM 2.2.1.6）。`mod = 00` 加上 SIB base 為 `101`，是沒有 base 暫存器的 32 位元位移量。

拿 `-O0` 下 `grade` 裡的 `8d 44 08 fa` 為例。操作碼 `8D` 是 `lea`。ModRM `44` 是 `01 000 100`：8 位元位移量、reg 為 `%eax`，後面跟著 SIB。SIB `08` 是 `00 001 000`：scale 1、index `%rcx`、base `%rax`。位移量位元組 `fa` 是 -6。AT&T 文字是 `leal -0x6(%rax,%rcx), %eax`，它計算 `score / 10 - 6`，也就是 switch 的索引。

### 位移量就是連結器寫入的地方

`48 8d 0d 00 00 00 00` 是 `leaq (%rip), %rcx`。那四個零位元組是 RIP 相對運算元的位移量欄位。在可重定位的目的檔裡，它們是佔位用的。`.rela.text` 中偏移 `0x69` 的項目寫著 `R_X86_64_PC32.rodata-0x4`。psABI（Table 4.9）把 `R_X86_64_PC32` 定義為 `S + A - P`：符號位址加上加數，減去該欄位的位址。

處理器把該欄位加上下一道指令的位址，所以最終目標是 `S + A + (end - P)`。對這個 `lea` 來說，欄位是最後四個位元組，所以 `end - P` 是 4，目標是 `.rodata + (-4) + 4 =.rodata + 0x0`。-4 這個加數事先抵銷了那四個位元組。fixtures 裡每個 RIP 相對運算元的加數都內含這個 -4，所以 `-O1` 那個 `lea` 上的 `.rodata+0x10` 代表的是 `.rodata+0x14`。

解碼器記錄每道指令內位移量欄位的偏移。`resolve_reference()` 拿那個偏移去重定位表查詢，並回報該運算元在連結後會指向哪裡。就是這一個函式，把 `leaq (%rip), %rcx` 變成「位於 `.rodata+0x0` 的那張表」。

### 立即值最多 32 位元，只有一個例外

SDM 2.2.1.5 說，在 64 位元模式下立即值最多仍是 32 位元，並做符號延伸。例外是 `MOV r64, imm64`（`B8+r` 加上 `REX.W`），AT&T 語法稱它為 `movabsq`。解碼器在算術指令裡把 8 位元立即值當成有號數讀取（`83 c1 fa` 是 `addl $-0x6, %ecx`），在位移次數與 shuffle 選擇子裡則當成無號數讀取（`pshufd $0xee`）。這個區分和 `llvm-objdump` 印出的結果一致。

近距離分支、`push` 與 `pop` 預設使用 64 位元運算元，並忽略 `66`（SDM 2.2.1.7）。這就是為什麼解碼器不必讀運算元大小前綴，就把它們命名為 `pushq`、`popq`、`callq` 與 `retq`。

## 手動解碼一道指令

在信任程式碼之前，先在紙上解碼 `grade` 裡的 `48 69 c0 67 66 66 66`。

1. `48` 落在 `40` 到 `4F` 之間，所以它是 `W = 1` 的 REX。運算元大小是 64 位元。
2. `69` 是 `IMUL r, r/m, imm32`。
3. `c0` 是 ModRM `11 000 000`：暫存器形式，reg 為 `%rax`，r/m 為 `%rax`。
4. 接下來四個位元組是立即值，小端序：`0x66666667`。
5. AT&T 的順序是立即值、來源、目的地：`imulq $0x66666667, %rax, %rax`。

一共七個位元組，`llvm-objdump` 印出的文字也一樣。這個常數是倒數，讓 clang 能用一次乘法，加上緊接著的 `sarq $0x22`（位移 34 位元），來完成除以 10。你會在第 34 課再見到這一對，在那裡提升器會把它變回 `score / 10`。

解碼器在 `Decoder.decode()`、`_State.modrm()` 與 `_State.finish()` 裡做這五個步驟。依照這個順序讀，並把每個分支對應到它 docstring 裡點名的 SDM 章節。

## 線性掃描

Schwarz、Debray 與 Andrews 在〈Disassembly of Executable Code Revisited〉（WCRE 2002）的 3.1 節描述了線性掃描。從程式碼區段的第一個位元組開始，解碼一道指令，從它之後的位元組繼續，直到結尾才停。`objdump` 是這樣運作的，`llvm-objdump` 也是。

```python
def linear_sweep(code: bytes, start: int = 0, end: int | None = None) -> SweepResult:
    position = start
    while position < end:
        try:
            instruction = decode(code[:end], position)
        except DecodeError:
            undecodable.append((position, code[position]))
            position += 1
            continue
        instructions.append(instruction)
        position = instruction.end
```

這個方法只有一種失敗模式，論文的 Figure 1 就呈現了它。屬於資料的位元組被解碼成指令，接著解碼器會有一段時間錯過真正的指令邊界。在 x86 上，解碼器通常幾個位元組內就會重新同步，這正是這種錯誤難以察覺的原因。只有遇到無效的操作碼時才會被偵測到，而論文的結論是這些演算法「fail silently」（會無聲地失敗）。

線性掃描也是這一課的比對基準（oracle）。解碼器必須在每個 fixture 的每道指令上與 `llvm-objdump -d` 一致，而 `llvm-objdump` 本身就是線性掃描。擷取下來的文字放在 `code/fixtures/*.objdump.txt`。測試把每一行解析成位址、位元組與文字，丟掉 `#` 之後的註解，然後比對。四個目的檔分別有 86、56、84 與 11 道指令，合計 237 道，解碼器全部吻合。

## 遞迴下降

同一篇論文的 3.2 節把第二種方法稱為遞迴走訪。從一個已知的進入點開始，一直解碼到遇到控制轉移為止。遇到直接跳躍，就從目標繼續。遇到條件分支，就從目標和下一道指令兩處繼續；遇到呼叫，就從它之後繼續，因為被呼叫者會返回。遇到返回就停。維護一個已造訪位址的集合，讓走訪能夠結束。

```python
if instruction.flow == "branch":
    worklist.append(instruction.target)
    address = instruction.end
elif instruction.flow == "indirect-jump":
    table = resolver(instruction, instructions) if resolver else None
    if table is None:
        unresolved.append(instruction)
        break
```

它的失敗模式正好相反。間接跳躍的位元組裡沒有目標。走訪在那裡停下，所有只能經由那個跳躍抵達的區塊都維持未知。論文的 Figure 2 呈現了第二種風險：從重定位推導出的目標集合，指到某道指令的中間。`main.py` 裡的遞迴下降把這種情況記錄為衝突，並停止那條路徑，讓重疊被看見，而不是被無聲地解碼兩次。

Andriesse 等人在 981 個由編譯器產生的二進位檔上，測量了九個反組譯器（USENIX Security 2016）。內嵌資料與重疊程式碼在真實編譯器輸出中，比文獻所假設的更少見，真正困難的基本問題是還原函式邊界。兩個發現都要記住。下一節的陷阱在編譯器輸出中很少見。`grade` 裡的間接跳躍則很常見。

## 一個線性掃描出錯、遞迴下降正確的 fixture

`code/fixtures/sweep-trap.s` 是 24 個位元組的手寫組合語言，函式本體裡夾著一張四位元組的表。函式用 `movzbl (%rcx,%rax), %eax` 索引這張表，並跳過它。

```asm
lookup:
        movslq  %edi, %rax
        leaq    .Ltable(%rip), %rcx
        movzbl  (%rcx,%rax), %eax
        jmp     .Ldone
.Ltable:
        .byte   0x31, 0xc0, 0x90, 0x48
.Ldone:
        addl    $1, %eax
        retq
```

用 `clang -target x86_64-unknown-linux-gnu -c sweep-trap.s` 建置它。這四個表格位元組是特意挑選的，讓它們能被解碼成看似合理的指令。`31 c0` 是 `xorl %eax, %eax`。`90` 是 `nop`。`48` 是 REX 前綴，所以線性掃描會把它和真正的 `addl $1, %eax` 的三個位元組併在一起，印成 `addq $0x1, %rax`。擷取下來的 `llvm-objdump` 輸出正好顯示了這一點：

```text
       e: eb 04                        	jmp	0x14 <lookup+0x14>
      10: 31 c0                        	xorl	%eax, %eax
      12: 90                           	nop
      13: 48 83 c0 01                  	addq	$0x1, %rax
      17: c3                           	retq
```

這份清單看起來沒有任何地方壞掉。每個位元組都解碼了，每個助記符都是真的，`retq` 也在。但這份清單在三個地方是錯的。位於 `0xe` 的跳躍以 `0x14` 為目標，而清單裡沒有任何指令從 `0x14` 開始。實際在 `0x14` 執行的指令是 32 位元的 `addl`，清單卻在早一個位元組的地方顯示一個 64 位元的 `addq`。四個表格位元組被呈現為程式碼。

從 `lookup` 符號開始的遞迴下降解碼出六道指令，順著跳躍到 `0x14`，並回報 `addl $0x1, %eax`。四個表格位元組，以及 `plus_one` 之前的八個填充位元組，它一個都不認領。`main.py` 裡的 `trap_report()` 印出這項比較：

```json
"linearSweep": {
  "instructions": 9,
  "atJumpTarget": {"starts": "0x13", "text": "addq\t$0x1, %rax", "startsAtTarget": false},
  "claimedDataBytes": 4,
  "claimedPaddingBytes": 8
},
"recursiveDescent": {
  "instructions": 6,
  "atJumpTarget": "addl\t$0x1, %eax",
  "claimedDataBytes": 0,
  "claimedPaddingBytes": 0
}
```

測試 `test_sweep_and_objdump_share_the_same_mistake` 斷言 `llvm-objdump` 在 `0x13` 印出了 `addq $0x1, %rax`。比對基準本身就是線性掃描，繼承了它的盲點。與比對基準一致，檢查的是解碼器；遞迴下降檢查的是哪些指令會執行。

## 基本區塊

Allen 在〈Control Flow Analysis〉（1970）中定義了基本區塊。它是一串指令，只能從第一道指令進入、只能從最後一道指令離開。Yakdan 等人在〈No More Gotos〉（NDSS 2015）的 II.A.2 節，為反編譯重新陳述了這個定義，並以函式進入點作為標頭節點。

建構方式是對已解碼、依位址排序的指令做兩趟掃描。第一趟收集領頭指令（leader）。領頭指令是進入點、分支或跳躍的目標、表格的目標，或任何控制轉移之後的那道指令。第二趟在每個領頭指令處，以及位址序列中的每個空隙處，開始一個新區塊。

```python
for instruction in self.instructions:
    if instruction.address in leaders or current is None or current.end != instruction.address:
        current = Block(instruction.address, [])
        self.blocks[instruction.address] = current
    current.instructions.append(instruction)
```

邊由每個區塊的最後一道指令決定。返回沒有後繼。跳躍有一個，標為 `jump`。條件分支有兩個，標為 `taken` 與 `fallthrough`。位於區塊結尾的一般指令會落入下一個區塊，這發生在下一道指令是分支目標的時候。間接跳躍的後繼是其表格的目標，標為 `table`；或者沒有後繼，此時該區塊會被記錄在 `unresolved` 裡。

同一趟掃描還會得出另外兩個事實。進入點無法抵達的區塊是不可達的，而 `-O0` 下對 `grade` 做線性掃描會產生五個這樣的區塊。起始位址落在另一種方法清單中某道指令內部的區塊，就是陷阱裡那種重疊的情況。

## total 的控制流程圖

`-O1` 下的 `total` 是 31 個位元組、13 道指令：

```text
      40: 85 f6                        	testl	%esi, %esi
      42: 7e 18                        	jle	0x5c <total+0x1c>
      44: 89 f1                        	movl	%esi, %ecx
      46: 31 d2                        	xorl	%edx, %edx
      48: 31 c0                        	xorl	%eax, %eax
      4a: 66 0f 1f 44 00 00            	nopw	(%rax,%rax)
      50: 03 04 97                     	addl	(%rdi,%rdx,4), %eax
      53: 48 ff c2                     	incq	%rdx
      56: 48 39 d1                     	cmpq	%rdx, %rcx
      59: 75 f5                        	jne	0x50 <total+0x10>
      5b: c3                           	retq
      5c: 31 c0                        	xorl	%eax, %eax
      5e: c3                           	retq
```

領頭指令是 `0x40`（進入點）、`0x44`（`jle` 之後）、`0x50`（`jne` 的目標）、`0x5b`（`jne` 之後），以及 `0x5c`（`jle` 的目標）。五個區塊，五條邊：

| 從 | 到 | 種類 | 原因 |
|---|---|---|---|
| `0x40` | `0x44` | fallthrough | `jle` 沒有跳，count 為正 |
| `0x40` | `0x5c` | taken | count 為零或負數，回傳 0 |
| `0x44` | `0x50` | fallthrough | `nopw` 是區塊內的對齊，執行會穿過它 |
| `0x50` | `0x50` | taken | `jne 0x50`，即迴圈 |
| `0x50` | `0x5b` | fallthrough | 離開迴圈，回傳總和 |

位於 `0x4a` 的六位元組 `nopw` 是填充，讓位於 `0x50` 的迴圈開頭落在 16 位元組邊界上。它可以抵達，所以屬於區塊 `0x44`。最後一個 `retq` 之後、位於 `0x5f` 的單位元組 `nop` 也是填充，但沒有任何東西會抵達它。對這個函式做線性掃描會為它多建第六個區塊，而 `unreachable()` 會把它列出來。

在 `-O2` 下，同一個函式是 140 個位元組，有兩個迴圈。位於 `0x80` 的 SSE2 本體每一輪用 `paddd` 加總八個值，純量的剩餘部分則在 `0xc0` 執行。控制流程圖有兩條回邊，`0x80 -> 0x80` 與 `0xc0 -> 0xc0`，測試套件兩條都會檢查。

## 用迭代演算法計算支配者

當從進入點到區塊 `b` 的每一條路徑都經過區塊 `d`，就說 `d` 支配 `b`。`b` 的直接支配者，是 `b` 的支配者中最接近 `b` 的那一個。這個概念可以追溯到 Prosser（1959），經由 Allen（1970）發展而來，而它正是第 34 課正確擺放 `if` 與 `while` 所需要的結構。

Cooper、Harvey 與 Kennedy 寫了〈A Simple, Fast Dominance Algorithm〉（2001）。他們主張，以反向後序執行、並採用精簡表示法的資料流公式，在約一千個節點以下的圖上勝過 Lengauer-Tarjan（1979）。他們的論文說自己的目的「not to present a new algorithm」（不是提出一個新演算法）。它說明了簡單的演算法在實務上可以勝出，而且是很好的教學工具。一個函式的控制流程圖幾乎從來不會有一千個節點。

```python
def intersect(first: int, second: int) -> int:
    while first != second:
        while number[first] > number[second]:
            first = idom[first]
        while number[second] > number[first]:
            second = idom[second]
    return first

changed = True
while changed:
    changed = False
    for start in order[1:]:
        processed = [p for p in self.predecessors(start) if p in idom]
        candidate = processed[0]
        for other in processed[1:]:
            candidate = intersect(other, candidate)
        if idom.get(start) != candidate:
            idom[start] = candidate
            changed = True
```

`number` 存放每個區塊在反向後序中的位置，進入點為 0。`intersect` 讓兩根手指沿著目前的支配樹往上走，直到兩者相遇。論文用後序編號與 `<` 寫這個比較。這段程式碼用的是反向後序編號，所以比較是 `>`。其他部分都照著論文的虛擬碼。

對 `-O1` 下的 `total`，結果是 `idom(0x44) = 0x40`、`idom(0x50) = 0x44`、`idom(0x5b) = 0x50`，以及 `idom(0x5c) = 0x40`。邊 `0x50 -> 0x50` 是一條回邊，因為它的目標支配它的來源，而回邊標示了一個迴圈（Allen 1970）。`back_edges()` 會回傳它。測試 `test_dominators_on_a_hand_built_diamond_with_a_loop` 在一段帶有匯合點的 16 位元組序列上執行同一份程式碼，讓 `intersect` 看到兩個前驅。

## -O0 下 grade 裡的跳躍表

在 `-O0` 下，clang 把 `grade` 裡的 `switch` 編譯成位置無關的跳躍表慣用寫法：

```text
      5d: 83 e8 04                     	subl	$0x4, %eax
      60: 77 38                        	ja	0x9a <grade+0x6a>
      62: 48 8b 45 f0                  	movq	-0x10(%rbp), %rax
      66: 48 8d 0d 00 00 00 00         	leaq	(%rip), %rcx
		0000000000000069:  R_X86_64_PC32	.rodata-0x4
      6d: 48 63 04 81                  	movslq	(%rcx,%rax,4), %rax
      71: 48 01 c8                     	addq	%rcx, %rax
      74: ff e0                        	jmpq	*%rax
```

把它讀成四個事實。`subl $0x4` 後面接 `ja` 是邊界檢查：大於 4 的索引會跳到位於 `0x9a` 的預設 case，所以這張表有五個項目。`leaq` 連同它的重定位，把表的位址放進 `%rcx`，而前一節已經說明那個位址是 `.rodata+0x0`。`movslq` 載入一個以 4 為比例縮放的有號 32 位元項目。`addq` 加上表的基底，所以每個項目都是從表到其 case 區塊的距離。

在目的檔裡，表格的每個位元組都是零。目標只以 `.rela.rodata` 裡的重定位形式存在：

```text
RELOCATION RECORDS FOR [.rodata]:
OFFSET           TYPE                     VALUE
0000000000000000 R_X86_64_PC32            .text+0x91
0000000000000004 R_X86_64_PC32            .text+0x8c
0000000000000008 R_X86_64_PC32            .text+0x87
000000000000000c R_X86_64_PC32            .text+0x82
0000000000000010 R_X86_64_PC32            .text+0x86
```

對位於偏移 `4k` 的第 `k` 個項目套用 `S + A - P`。存入的值是 `.text + A - (.rodata + 4k)`，程式碼再把 `.rodata + 0` 加上去，所以目標是 `.text + A - 4k`。第 0 項是 `0x91 - 0 = 0x91`，第 1 項是 `0x8c - 4 = 0x88`，第 2 項是 `0x87 - 8 = 0x7f`。第 3 項與第 4 項是 `0x82 - 12 = 0x76` 與 `0x86 - 16 = 0x76`。`score / 10` 的 case 6、7、8、9 與 10，分別跳到存入 1、2、3、4 與 4 的區塊。這和 C 原始碼逐行吻合，包括 9 與 10 共用的 case。

`recover_table()` 做的就是這項算術。`jump_table_resolver()` 從 `jmpq` 往回比對這個慣用寫法。它找出產生該暫存器的 `addq`、載入它的 `movslq`、產生基底的 `leaq`，以及做邊界檢查的 `ja`。接著遞迴下降把四個不同的目標推進工作清單，繼續走下去。連結後的可執行檔，表裡放的是最終值，沒有重定位。這時同一個函式會讀取有號 32 位元項目並加上表的位址，而 `evidence` 會記錄目標是由哪條路徑產生的。

`grade` 在 `-O0` 下的數字，出自 `python3 code/main.py cfg code/fixtures/ledger-x86_64-O0.o grade`：

| 方法 | 指令數 | 區塊數 | 邊數 | 位元組 | 錯在哪裡 |
|---|---|---|---|---|---|
| 線性掃描 | 34 | 9 | 7 | 118 程式碼 + 10 填充 | 5 個不可達區塊，沒有邊進入四個 case 區塊，填充被解碼成 `nopw` |
| 遞迴下降 | 25 | 3 | 2 | 82 程式碼 | 36 個程式碼位元組從未抵達，位於 `0x74` 的 `jmpq *%rax` 未解析 |
| 帶表格的遞迴下降 | 33 | 8 | 11 | 118 程式碼 | 沒有 |

有了表格，支配樹就完整了。每個 case 區塊的 `idom` 都是 `0x62`，也就是含有跳躍的那個區塊。`0xa1` 的 `idom` 是進入點 `0x30`，因為從 `0x9a` 出發的預設路徑不經過 `0x62` 就能抵達 `0xa1`。

## 最佳化器在 -O1 下對 grade 做了什麼

你會看到有人把 `grade` 描述成一個會被編譯成跳躍表的 switch。位元組說的事情更具體。在 `-O1` 與 `-O2` 下，`grade` 裡根本沒有間接跳躍：

```text
      2c: 83 f9 04                     	cmpl	$0x4, %ecx
      2f: 77 0c                        	ja	0x3d <grade+0x2d>
      31: 89 c8                        	movl	%ecx, %eax
      33: 48 8d 0d 00 00 00 00         	leaq	(%rip), %rcx
		0000000000000036:  R_X86_64_PC32	.rodata+0x10
      3a: 8b 04 81                     	movl	(%rcx,%rax,4), %eax
      3d: c3                           	retq
```

重定位加數 `0x10` 加上慣常的 4，把表放在 `.rodata+0x14`。載入是一個普通的 `movl`，那裡的位元組是 `01 00 00 00 02 00 00 00 03 00 00 00 04 00 00 00 04 00 00 00`。編譯器把五個 case 區塊換成了一張由五個回傳值組成的表。有重定位、有表、有邊界檢查。控制流程是三個區塊、三條邊，以及一個條件分支。`find_value_tables()` 把它回報為一張 `value-table`，項目為 `[1, 2, 3, 4, 4]`，`evidence: "bytes"`。

`-O2` 下的 `grade_label` 更進一步。由五個字串指標組成的 `labels` 陣列，變成了位於 `.rodata+0x0`、由五個 32 位元偏移組成的表。每個項目都帶有一筆針對字串區段的 `R_X86_64_PC32` 重定位，函式再把表的位址加到它載入的項目上。`recover_table()` 讀取這五筆重定位，回傳指進 `.rodata.str1.1` 的偏移 `0, 2, 4, 6, 8`，那裡存放的是 `F`、`D`、`C`、`B` 與 `A`。還原跳躍表的那套算術，也能還原相對資料表，因為兩者都是在已知偏移上的 `S + A - P`。

這兩種建置給的教訓是：說出位元組顯示的東西。跳躍表改變的是控制流程圖。值表改變的是一次載入。把兩者都叫做「那個 switch」，會把第 34 課必須重建的差異藏起來。

## rea 與 Ghidra 在這裡給你什麼

rea 6.5.0 搭配 Ghidra 12.1.4 提供者時，會從 `procedure_assembly` 以一個字串回傳某個函式的 Listing 文字。`inspect_native_instruction` 回傳一道指令的位元組、長度、解碼器文字、運算元記號、帶型別的參照，以及流程，其中返回是從 p-code 分類而來的。`xrefs` 回傳從 Ghidra 的 `ReferenceManager.getReferencesTo` 取得、排序且不重複的來源位址。`analyze_function` 帶有函式的控制流程圖與 `body`。`procedure_info` 以閉區間給出函式本體，並警告「Gaps and shared tails must not be treated as owned bytes」（空隙與共用的尾段不可被當成自有的位元組）。

這些事實每一個都是 Ghidra 的遞迴下降加上它的分析器，再序列化後的結果。rea 的分析設定檔為 `instruction_flow_evidence`、`function_references` 與 `jump_table_evidence` 固定了契約版本。因此一個結果會指出產生它的規則。它做不到的，是把推導過程攤開來給你看。當 Ghidra 沒找到表，流程就是「unknown」，而那些 case 區塊會從呼叫者、被呼叫者與控制流程圖中消失。

現在推導過程你有了。對同一個目的檔執行 `python3 code/main.py cfg`，拿區塊起點、邊數與還原出的表，去跟提供者回傳的結果比較。兩者一致之處，你就有兩個獨立的推導。兩者不同之處，你就有一個具體的位址可以去看，那正是第 35 課記錄為未知的東西。

關於解碼器作為一個程式，補充一點。Capstone 6.0.0-Alpha10（2026-07-21）修正了 CVE-2026-55893 與 CVE-2026-55894 所涉及的越界讀取與寫入，而 5.0.9（2026-05-28）也向下移植了 CVE 修正。解碼器讀的是不是它自己寫的位元組。15 位元組的上限、`_Cursor.byte()` 裡的截斷檢查，以及拒絕猜測未知操作碼，保護 `main.py` 免於處理它原本沒有設計要處理的輸入。

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/33-disassembly-and-control-flow
python3 code/main.py
npx tsx code/main.ts
```

輸出是一份 JSON 報告。它為每個 fixture 目的檔給出與比對基準的一致程度。為每個函式給出三種方法下的指令數、區塊數與邊數。它也列出不可達區塊、未解析的間接跳躍、回邊、直接支配者，以及任何表格。最後是陷阱的比較。

預期的形狀：

```json
{
  "fixtures": {
    "ledger-x86_64-O0.o": {
      "oracle": "86/86 instructions agree with llvm-objdump",
      "functions": {
        "grade": {
          "range": "0x30-0xa6",
          "paddingBytes": 10,
          "linearSweep": {"instructions": 34, "blocks": 9, "edges": 7, "unreachableBlocks": ["0x76", "0x7f", "0x88", "0x91", "0xa6"], "...": "..."},
          "recursiveDescent": {"instructions": 25, "blocks": 3, "edges": 2, "unresolvedIndirectJumps": ["0x74"], "...": "..."},
          "recursiveDescentWithTables": {"instructions": 33, "blocks": 8, "edges": 11, "...": "..."},
          "tables": [{"kind": "jump-table", "table": ".rodata+0x0", "count": 5, "entries": ["0x91", "0x88", "0x7f", "0x76", "0x76"], "evidence": "relocation", "...": "..."}]
        }
      }
    }
  },
  "sweepTrap": {"...": "..."}
}
```

依照這個順序閱讀 `code/main.py`：

1. `ElfObject` 讀取區段標頭、符號與 `.rela.*` 項目，`symbolize()` 則用 `llvm-objdump` 的方式為位址命名。
2. `Decoder.decode()` 讀取前綴與 REX，然後依單位元組或雙位元組操作碼對照表分派。
3. `_State.modrm()` 讀取 ModRM、SIB 與位移量，並記錄位移量欄位的偏移。
4. `resolve_reference()` 對位移量或立即值欄位上的重定位套用 `S + A - P`。
5. `linear_sweep()` 與 `recursive_descent()` 是兩種方法，各自記錄自己的失敗。
6. `recover_table()` 與 `jump_table_resolver()` 透過重定位或位元組讀取表格。
7. `ControlFlowGraph` 建立領頭指令、區塊與帶型別的邊，`dominators()` 則是那個迭代演算法。
8. `analyze_function()` 對一個函式執行每種方法，`compare_with_oracle()` 則檢查解碼器。

另外還有兩個命令。`python3 code/main.py disasm FILE.o` 印出一份清單，並在每道帶有重定位的指令後面附上重定位目標。`python3 code/main.py cfg FILE.o FUNCTION` 印出單一函式的分析結果。

## 框架應用

面對一個新的目的檔，依這個順序使用三種方法。

1. 先執行比對基準的比較。在普通指令上與 `llvm-objdump` 不一致的解碼器有 bug，之後的每個結構都會繼承它。
2. 從每個函式符號執行遞迴下降，並閱讀 `unresolved`。每個項目都是一個你還沒拿到目標的間接跳躍或呼叫。
3. 對每個未解析的跳躍，找出表格慣用寫法，以及指向表格的重定位。如果慣用寫法對不上，就讀跳躍之前的位元組，寫下你看到的東西。那份筆記就是第 35 課的第一個未知。
4. 逐位元組比較線性掃描與遞迴下降。只有線性掃描認領的位元組是填充或資料。兩者都不認領的位元組，是不可達的，或屬於一個你還沒找到的函式。
5. 從帶有還原表格的遞迴下降建出控制流程圖，並閱讀回邊。每一條都是一個迴圈，第 34 課會把它變成 `while` 或 `for`。

把比對基準的文字檔和目的檔放在一起保存。換到新的編譯器版本時，要重新擷取，因為清單變了，就是 fixture 變了。

## 互動實驗

### 實驗 A：先在紙上解碼，再核對

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/33-disassembly-and-control-flow/code
python3 -q
```

執行：

```python
from main import *
decode(bytes.fromhex("48 8d 0d 00 00 00 00"), 0).text
decode(bytes.fromhex("8d 44 08 fa"), 0).text
decode(bytes.fromhex("66 66 66 66 66 2e 0f 1f 84 00 00 00 00 00"), 0).length
```

每次呼叫之前，先寫下你的預期。然後把第一個裡的 `48` 拿掉，看運算元大小如何改變。接著試試 `decode(bytes.fromhex("0f 0a"), 0)`，並閱讀 `DecodeError`。

### 實驗 B：lea 上的重定位

```python
elf = load_fixture("ledger-x86_64-O0.o")
code = elf.section(".text").data
lea = decode(code, 0x66)
lea.displacement_offset
resolve_reference(elf, lea)
```

參照顯示為 `.rodata+0x0`。把位址改成 `grade_label` 裡的 `0x116`，讀出指進 `.data` 的參照。接著解碼位於 `0x10e` 的 `callq` 並解析它。立即值欄位帶有 `R_X86_64_PLT32 grade-0x4`，解析出的目標是 `0x30`，也就是 `grade`。

### 實驗 C：看兩種方法意見分歧

```python
trap = load_fixture("sweep-trap.o")
text = trap.section(".text").data
[i.text for i in linear_sweep(text, 0, 0x20).instructions]
[i.text for i in recursive_descent(text, [0], 0x20).sorted_instructions()]
```

數一數每個清單裡的指令，找出從 `0x13` 開始的那一道。然後把 `sweep-trap.s` 裡最後一個表格位元組從 `0x48` 改成 `0xe8`，重新建置，兩種方法再各跑一次。線性掃描現在會把 `addl` 與 `retq` 吞進一個目標在區段之外的 `callq` 裡。這個函式看起來就沒有返回了。

### 實驗 D：手動計算支配者

```python
analysis = analyze_function(load_fixture("ledger-x86_64-O1.o"), "total")
analysis.cfg.edges
analysis.cfg.reverse_postorder()
analysis.cfg.dominators()
analysis.cfg.back_edges()
```

在紙上畫出五個區塊，並在看結果之前先算出支配者。然後對 `-O0` 下的 `grade` 執行同樣這四行，並解釋為什麼 `idom(0xa1)` 是 `0x30` 而不是 `0x62`。

## 練習實驗

在 fixtures 裡加入一個間接呼叫點，並延伸分析。

要求：

- 寫一個 C 函式，透過從一個小陣列中選出的函式指標進行呼叫。在 `-O0` 與 `-O1` 下建置它，並把目的檔連同它們的 `llvm-objdump` 文字一起提交。
- 讓解碼器在兩個目的檔上都與比對基準一致。只有在 fixture 裡的某道指令需要時，才加入操作碼。
- 延伸 `recursive_descent()`，讓間接呼叫把呼叫點記錄在 `calls` 裡、目標為 `None`，並在它之後繼續。
- 寫一個解析器，透過重定位讀取函式指標陣列，並回報可能的被呼叫者。
- 把被呼叫者集合以 `indirectCalls` 加進函式報告，並為每個目標附上證據種類。
- 寫一個測試，當解析器回傳的目標不是函式符號時就失敗。

成功的意思是：`python3 code/main.py cfg` 為每個可能的被呼叫者命名，並附上證明它的重定位，而且比對基準的比較在每個目的檔上仍然通過。

## 評分實驗

關於本課 fixtures 的五個問題。用你寫好的程式碼找出每個答案，然後寫進 `code/lab_answers.json`。數字寫成數字，或寫成像 `"0x40"` 這樣的十六進位字串；清單寫成 JSON 清單。

1. `t1`：-O1 下 grade 中由遞迴下降解碼出的指令數。
2. `t2`：-O1 下 total 中的基本區塊數。
3. `t3`：-O1 下 total 中迴圈開頭的位址，寫成十六進位。
4. `t4`：在 sweep-trap.o 中，涵蓋 0x14 的那道線性掃描指令的起始位址，寫成十六進位。
5. `t5`：-O0 下 grade 的跳躍表項目數。

檢查你的答案：

```bash
cd phases/13-tools-and-protocols/33-disassembly-and-control-flow
python3 code/lab.py
npx tsx code/lab.ts
```

檢查器會在已提交的 fixtures 上用 `code/main.py` 算出每個預期值。它為每個任務印出 `PASS`、`FAIL` 或 `TODO`，再加上一個分數，只有五題全部通過時才以 0 結束。`python3 code/lab.py my-answers.json` 會檢查另一個檔案。`code/tests/test_lab.py` 證明檢查器會接受正確答案、拒絕錯誤答案。

### 看它實際運作

[Inside a Decompiler](https://aiengineeringfromscratch.com/inside-a-decompiler?program=trap&sweep=linear) 這台機器把本課當成它的解碼床與區塊板來執行。這個連結會以線性掃描打開 `sweep-trap.o`：解碼床顯示四個資料位元組被解碼成程式碼，一根插針標出位於 `0x14` 的跳躍目標，它落在 `0x13` 那道 `addq` 的內部。把解碼器切換成遞迴下降，就能看到跳躍跨過資料。

## 課程產物

本課附有 `outputs/skill-disassembly-and-control-flow.md`。用它把一個目的檔與一個函式名稱，轉成一份經過核對的清單、區塊、帶型別的邊、支配者，以及每一個未解析的轉移。它要求比對基準的比較、兩種反組譯方法、位元組帳目、每張還原表格的重定位證據，以及一份說明哪些仍屬未知的陳述。

## 驗證成果

執行示範與確定性的測試套件：

```bash
cd phases/13-tools-and-protocols/33-disassembly-and-control-flow
python3 code/main.py
npx tsx code/main.ts
python3 code/tests/test_main.py
```

驗證應該證明：

- 解碼器在四個 fixture 目的檔的全部 237 道指令上都與 `llvm-objdump -d` 一致
- REX.W 選擇 64 位元運算元，REX.R 與 REX.B 延伸暫存器欄位
- ModRM 與 SIB 能呈現 AT&T 記憶體運算元，包括 scale、index 與有號位移量
- RIP 相對位移量會連同它在指令內的欄位偏移一起記錄
- 重複的舊式前綴與段覆寫的解碼結果和比對基準相同
- 強制的 `66` 前綴選擇 SSE 操作碼，並讓暫存器維持 32 位元
- 8 位元立即值在算術中做符號延伸，在位移次數中則是無號數
- 超過 15 個位元組的指令、被截斷的指令，以及未知的操作碼，都會引發 `DecodeError`
- `lea` 上的 `R_X86_64_PC32` 解析到表格，`call` 上的 `R_X86_64_PLT32` 解析到被呼叫者
- 線性掃描把陷阱表格解碼成程式碼，且在跳躍目標處沒有指令
- 遞迴下降從不認領表格或填充，並在目標處讀出 `addl $0x1, %eax`
- `llvm-objdump` 在陷阱上犯了和線性掃描一樣的錯
- 落在指令內部的進入點會被記錄為衝突
- 未解析的間接跳躍會讓遞迴下降停下，並被列出
- `-O1` 下的 `total` 有五個區塊、五條帶型別的邊、一條回邊，以及預期的直接支配者
- 一個手工建構、帶有迴圈的菱形圖，得出演算法所定義的支配者
- `-O2` 下的 `total` 有兩個迴圈
- `-O0` 下的 `grade` 從 `.rela.rodata` 得出一張五個項目的跳躍表，目標為 `0x91, 0x88, 0x7f, 0x76, 0x76`
- 沒有表格時，`-O0` 下的 `grade` 有三個區塊與一個未解析的跳躍
- `-O1` 與 `-O2` 下的 `grade` 是一張值表 `[1, 2, 3, 4, 4]`，沒有間接跳躍
- `-O2` 下的 `grade_label` 透過五筆重定位讀取一張相對字串表
- 互動圖示內嵌的資料與分析產生的資料相同

## 生產環境的失敗模式

| 失敗 | 粗淺的工具會報告什麼 | 分析必須證明什麼 |
|---|---|---|
| `.text` 裡夾著資料 | 一份看似合理、每個位元組都被解碼的清單 | 遞迴下降不認領任何資料位元組，且跳躍目標是一道指令的開頭 |
| 最後一個返回之後的填充 | 函式結尾的一道 `nopw` 指令 | 這些位元組從進入點無法抵達 |
| 經由表格的間接跳躍 | 「jmp rax」加上四個死區塊 | 表格位址來自 `lea` 的重定位，項目數來自邊界檢查，目標來自 `.rela.rodata` |
| switch 被轉成值表 | 「一張帶有重定位的跳躍表」 | 一次從 `.rodata+0x14` 的 `movl` 載入、三個區塊、沒有間接轉移 |
| 位移量為零的呼叫 | `callq 0x113`，也就是下一道指令 | `R_X86_64_PLT32 grade-0x4` 解析到 `0x30` |
| 解碼器猜測未知的操作碼 | 一個看起來正確的助記符 | 附上位址的 `DecodeError`，且線性掃描記錄下該位元組 |
| 超過 15 個位元組的指令 | 一道非常長的「指令」 | 游標在讀取第 16 個位元組之前就引發錯誤 |
| 分支跳進某道指令的中間 | 兩份重疊的清單 | 一筆帶有兩個位址的衝突紀錄 |
| 迴圈被回報為一路直行、沒有分支的程式碼 | 虛擬碼裡沒有 `while` | 一條目標支配來源的回邊 |
| 比對基準擷取自不同的編譯器 | 測試在過時的文字上通過 | fixture 的 README 寫明確切的編譯器與命令 |

## 維運準則

對照比對基準解碼，從已知的進入點走訪控制流程，並把每個位元組歸類為已認領、填充、資料或不可達。每個間接目標都要從一筆你能指出來的重定位或表格還原。其餘的記錄為未知，並附上位址。

## 延伸閱讀

- [Intel 64 and IA-32 Architectures Software Developer's Manual, Volume 2, Chapter 2: Instruction Format](https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html)
- [AMD64 Architecture Programmer's Manual Volume 3, Chapter 1: Instruction Encoding](https://docs.amd.com/v/u/en-US/24594_3.38_APM_Vol3_PUB)
- [System V Application Binary Interface, AMD64 Architecture Processor Supplement, Table 4.9: Relocation Types](https://gitlab.com/x86-psABIs/x86-64-ABI)
- [Schwarz, Debray, Andrews, "Disassembly of Executable Code Revisited" (WCRE 2002)](https://www2.cs.arizona.edu/~debray/Publications/disasm.pdf)
- [Andriesse et al., "An In-Depth Analysis of Disassembly on Full-Scale x86/x64 Binaries" (USENIX Security 2016)](https://www.usenix.org/conference/usenixsecurity16/technical-sessions/presentation/andriesse)
- [Allen, "Control Flow Analysis" (1970)](https://doi.org/10.1145/800028.808479)
- [Cooper, Harvey, Kennedy, "A Simple, Fast Dominance Algorithm" (2001)](https://www.cs.tufts.edu/~nr/cs257/archive/keith-cooper/dom14.pdf)
- [Lengauer, Tarjan, "A fast algorithm for finding dominators in a flowgraph" (1979)](https://doi.org/10.1145/357062.357071)
- [Capstone 6.0.0-Alpha10 release notes](https://github.com/capstone-engine/capstone/releases/tag/6.0.0-Alpha10)
- 本課所描述的 rea 6.5.0 原始碼，標籤 `3b79af2`：`README.md`、`docs/ghidra-provider.md`、`docs/ghidra-dos.md`、`docs/reverse-engineering-tools.md`、`bridge/ghidra/ReaGhidraBridge.java`、`src/contracts/officialToolContracts.ts`、`src/ghidra/GhidraAnalysisProfile.ts`。
