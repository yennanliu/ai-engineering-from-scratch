# 提升到虛擬碼：從零打造 IR、SSA 與結構化

> 反編譯器的輸出是一個藏起推導過程的主張。當你自己把推導做出來，那份輸出的每一行都會變成你可以查核的東西。

**類型：** 實作
**程式語言：** Python, C
**先修單元：** 階段 13 · 32（從零認識 ELF）、階段 13 · 33（反組譯與控制流程）
**時間：** 約 150 分鐘

## 學習目標

- 把解碼後的 x86-64 指令提升到一個小型 IR，其中旗標、載入、儲存、分支、呼叫與返回都明確呈現。
- 把堆疊框槽位變成區域變數，把 System V 的引數暫存器變成參數。
- 在支配邊界上放置 phi 函式，建出最小 SSA，然後做代換、化簡，並移除死碼。
- 用後支配者與回邊，從控制流程圖還原出 `if`、帶 `else` 的 `if`、`while` 與 `do while`。
- 解釋乘以 `0x66666667` 為什麼等於除以 10，並證明這個恆等式。
- 逐行閱讀 Ghidra 對同一批函式產生的虛擬碼，替每一處差異指出背後的指令，或背後的猜測。

## 問題所在

你請 rea 給出 `ledger-x86_64-O1.o` 裡 `percent_change` 的虛擬碼。Ghidra 12.1.4 大約十秒就回答了：

```c
undefined1  [16] percent_change(int param_1,int param_2,ulong param_3)

{
  long lVar1;
  undefined1 auVar2 [16];
  undefined1 auVar3 [16];
  
  if (param_1 != 0) {
    lVar1 = (long)((param_2 - param_1) * 100);
    auVar3._0_8_ = lVar1 / (long)param_1 & 0xffffffff;
    auVar3._8_8_ = lVar1 % (long)param_1 & 0xffffffff;
    return auVar3;
  }
  auVar2._8_8_ = 0;
  auVar2._0_8_ = param_3;
  return auVar2 << 0x40;
}
```

原始碼只有四行。它接收兩個 `int` 值，回傳一個 `int`。Ghidra 卻回報了一個 16 位元組的回傳值，以及一個原始碼裡根本沒有的第三個參數。那十六個位元組的機器碼是正確的，Ghidra 也把每一個位元組都解碼對了。簽章是一個猜測，而文字裡沒有任何地方標示它是猜測。

rea 把這段文字當成 `procedure_pseudo_code` 結果回傳，並在紀錄上附了一條限制。這條限制寫著 "Pseudocode is Ghidra decompiler output, not original source and not text-equivalent to Hopper output"。`compare_functions` 工具把虛擬碼當成一行行的文字來比較差異。它自己的維度紀錄寫著 "Assembly is opaque provider text"，並說重定位正規化無法使用。rea 看不進這段文字的內部，只讀這段文字的代理也一樣看不進去。

rea 的 DX-Ball 紀錄顯示了代價。第一個反編譯結果是 `FUN_00406400(void)` 呼叫 `__ftol()`。指令視圖卻顯示出一個堆疊輸入與一個 x87 運算式。代理之所以繼續追下去，只是因為兩個視圖說法不一致。

這一課要打造反編譯器藏起來的那段推導。你從第 33 課解碼出來的 56 條指令出發，把它們提升到 IR、重新命名成 SSA、化簡，再做結構化。接著你把自己的虛擬碼和 Ghidra 對 `percent_change`、`grade` 與 `total` 的輸出並排，逐一交代每一處差異。測試會用 clang 編譯你的輸出，並在一組輸入網格上跟原始碼對跑。

```figure
lifting-stages-percent-change
```

## 測試夾具與基準答案

`code/fixtures/ledger.c` 是課程這一部分共用的測試夾具：

```c
int percent_change(int before, int after) {
    if (before == 0) return 0;
    return (after - before) * 100 / before;
}

int grade(int score) {
    switch (score / 10) {
    case 10:
    case 9: return 4;
    case 8: return 3;
    case 7: return 2;
    case 6: return 1;
    default: return 0;
    }
}

int total(const int *values, int count) {
    int sum = 0;
    for (int i = 0; i < count; i++) sum += values[i];
    return sum;
}
```

`grade_label` 也在這個檔案和目的檔裡，示範程式也會提升它。上面這三個函式才是這一課要測試的。

目的檔是用 `clang -target x86_64-unknown-linux-gnu -O1 -fno-asynchronous-unwind-tables -c ledger.c` 建出來的。`-O0` 的目的檔放在它旁邊，供堆疊槽位那一節使用。`code/fixtures/README.md` 列出了兩條指令、每個目的檔的 SHA-256，以及產生 Ghidra 夾具的那條 rea 指令。在釘選的工具鏈上，這次建置可以逐位元組重現。

解碼器的基準答案（oracle）是 `llvm-objdump -d -r`。它對兩個目的檔的輸出文字都已提交為 `ledger-x86_64-O1.objdump.txt` 與 `ledger-x86_64-O0.objdump.txt`。有一個測試會解析這些檔案，並依位址、位元組與 AT&T 文字逐條比對每一條指令。這涵蓋了 `-O1` 的全部 56 條指令，以及 `-O0` 的每一條指令。當 `llvm-objdump` 安裝在釘選的路徑上時，第二個測試會即時執行它，再比對一次。

以下是基準答案印出來的 `percent_change`：

```text
0000000000000000 <percent_change>:
       0: 85 ff                        	testl	%edi, %edi
       2: 74 09                        	je	0xd <percent_change+0xd>
       4: 29 fe                        	subl	%edi, %esi
       6: 6b c6 64                     	imull	$0x64, %esi, %eax
       9: 99                           	cltd
       a: f7 ff                        	idivl	%edi
       c: c3                           	retq
       d: 31 c0                        	xorl	%eax, %eax
       f: c3                           	retq
```

## 第 1 階段：從位元組到指令

第 33 課打造了解碼器。這一課保留一份小型副本，讓程式碼可以獨立執行。這份副本剛好涵蓋 clang 在 `-O0` 與 `-O1` 下為 `ledger.c` 產生的操作碼。遇到其他任何東西，它都會丟出 `DecodeError`，附上位址與操作碼位元組。

解碼器依照 Intel SDM 第 2 卷 2.1 節的位元組順序。前綴在最前面，接著是操作碼，然後是 ModR/M，然後是 SIB，然後是位移，最後是立即值。2.2.1 節加入了 REX 前綴，這是一個介於 `0x40` 到 `0x4F` 之間的位元組，必須緊貼在操作碼之前。REX.W 選擇 64 位元運算元，REX.R 擴充 `reg` 欄位，REX.X 擴充 SIB 的 index，REX.B 擴充 `r/m` 或 SIB 的 base。2.1.3 節定義了 ModR/M 的三個欄位 `mod`、`reg` 與 `r/m`，以及 SIB 的三個欄位 `scale`、`index` 與 `base`。在 64 位元模式下，`mod = 00` 搭配 `r/m = 101` 表示一個相對於下一條指令的 32 位元位移（2.2.1.6 節）。

| 操作碼位元組 | 形式 | 夾具範例 |
|---|---|---|
| `01 29 31 39 85 89` | `op Ev, Gv` | `29 fe` `subl %edi, %esi` |
| `03 2b 3b 8b 8d` | `op Gv, Ev` | `03 04 97` `addl (%rdi,%rdx,4), %eax` |
| `63` 搭配 REX.W | `movsxd Gv, Ev` | `48 63 c7` `movslq %edi, %rax` |
| `69` 與 `6b` | `imul Gv, Ev, imm` | `48 69 c0 67 66 66 66` |
| `83 /0 /5 /7` | `add sub cmp Ev, imm8` | `83 c1 fa` `addl $-0x6, %ecx` |
| `c1 /5 /7` | `shr sar Ev, imm8` | `48 c1 f9 22` `sarq $0x22, %rcx` |
| `f7 /7` | `idiv Ev` | `f7 ff` `idivl %edi` |
| `ff /0 /4` | `inc Ev`、`jmp Ev` | `48 ff c2` `incq %rdx` |
| `70` 到 `7f`、`eb`、`e8` | `jcc rel8`、`jmp rel8`、`call rel32` | `74 09` `je 0xd` |
| `99`、`c3`、`90`、`0f 1f` | `cltd`、`retq`、`nop` | `66 0f 1f 44 00 00` `nopw (%rax,%rax)` |

位於 `grade+0x23` 的 `leaq (%rip), %rcx` 長七個位元組，位移為零。目的檔在偏移 `0x36`，也就是位移欄位上，帶有一筆重定位 `R_X86_64_PC32.rodata+0x10`。提升器會在第 3 階段解析它。

## 第 2 階段：區塊與支配者

基本區塊是一串敘述，只有頂端一個入口、底端一個出口。這是 Allen（1970）的定義，每一篇反編譯論文都沿用它。`build_blocks()` 收集領頭指令（leader）：函式入口、函式內的每一個跳躍目標，以及每一個跳躍或返回之後的位址。每個區塊的後繼取決於它的最後一條指令。條件跳躍有兩個後繼，`jmp` 有一個。`ret` 沒有後繼，而以一般指令結尾的區塊會直落（fall through）到下一個領頭指令。

`-O1` 下的 `total` 有五個區塊：

| 區塊 | 指令 | 後繼 |
|---|---|---|
| `0x40` | `testl %esi, %esi` 接著 `jle 0x5c` | `0x5c`、`0x44` |
| `0x44` | `movl %esi, %ecx`、`xorl %edx, %edx`、`xorl %eax, %eax`、`nopw` | `0x50` |
| `0x50` | `addl (%rdi,%rdx,4), %eax`、`incq %rdx`、`cmpq %rdx, %rcx`、`jne 0x50` | `0x50`、`0x5b` |
| `0x5b` | `retq` | 結束 |
| `0x5c` | `xorl %eax, %eax` 接著 `retq` | 結束 |

`immediate_dominators()` 是 Cooper、Harvey 與 Kennedy（2001）的迭代演算法。它以逆後序走訪區塊，把已處理前驅的支配者取交集，直到不再變動為止。在這麼小的圖上，兩輪就結束了。對 `total`，它指出 `0x44` 支配 `0x50`。它也指出 `0x50` 透過回邊支配它自己，第 8 階段正是靠這一點找到迴圈。

同一個函式還會再跑兩次。`dominance_frontiers()` 在第 5 階段為 SSA 使用它。`post_dominators()` 在反轉的圖上加一個虛擬出口節點來跑它，以便在第 8 階段找出匯合點。

## 第 3 階段：提升到小型 IR

這個 IR 有六種敘述：`Assign`、`Store`、`Branch`、`Jump`、`IndirectJump` 與 `Return`。運算式包括常數、變數、帶寬度的二元運算、轉型（`sext`、`zext`、`trunc`）以及載入。另外還有五種形狀，它們存在的目的只是之後要被化簡掉：`Flags`、`Cond`、`Concat`、`SignFill` 與 `Symbolic`。

暫存器是以其 64 位元家族命名的變數。寫入 `%eax` 是對 `rax` 的一次寬度 32 的 `Assign`，讀取 `%eax` 則是以寬度 32 讀取 `rax`。在 64 位元模式下，32 位元寫入會零擴展到整個暫存器，所以之後以 64 位元讀取同一個值就是一次 `zext`。提升器不知道到達的定義是哪一個，所以它記下讀取寬度，讓 SSA 在第 5 階段插入轉型。

| 指令 | IR 敘述 |
|---|---|
| `subl %edi, %esi` | `flags = cmp(esi, edi)` 接著 `esi = esi - edi` |
| `testl %edi, %edi` | `flags = test(edi, edi)` |
| `je 0xd` | `if je(flags) goto 0xd else goto 0x4` |
| `xorl %eax, %eax` | `eax = 0` |
| `cltd` | `edx = signfill(eax)` |
| `idivl %edi` | `dividend = edx:eax`、`eax = dividend / edi`、`edx = dividend % edi` |
| `movslq %edi, %rax` | `rax = sext64(edi)` |
| `sarq $0x22, %rcx` | `rcx = rcx >>s 34` |
| `shrq $0x3f, %rax` | `rax = rax >>u 63` |
| `addl (%rdi,%rdx,4), %eax` | `flags = add(eax, load32(rdi + rdx * 4))` 接著 `eax = eax + load32(rdi + rdx * 4)` |
| `leaq (%rip), %rcx` 連同它的重定位 | `rcx = &.rodata+0x14` |
| `pushq %rbp`、`movq %rsp, %rbp`、`subq $0x10, %rsp`、`popq %rbp` | 什麼都沒有，只是堆疊框的簿記 |
| `retq` | `return rax` |

### 旗標是一個變數

每一條設定條件碼的指令都寫入一個名為 `flags` 的變數，每一條條件跳躍都讀取它。`cmp a, b` 寫入 `cmp(a, b)`，`test a, b` 寫入 `test(a, b)`，`sub` 則以副作用的方式寫入同樣的 `cmp` 形狀。`jcc` 變成 `Branch(Cond(cc, flags), target, fallthrough)`。兩者在第 6 階段相遇時，由條件碼決定比較運算子：

| 條件碼 | 在 `cmp(a, b)` 之後 | 在 `test(a, a)` 之後 |
|---|---|---|
| `je` | `a == b` | `a == 0` |
| `jne` | `a != b` | `a != 0` |
| `jl`、`jge`、`jle`、`jg` | 有號的 `<`、`>=`、`<=`、`>` | 與 0 做有號比較 |
| `jb`、`jae`、`jbe`、`ja` | 無號的 `<`、`>=`、`<=`、`>` | 與 0 做無號比較 |

`xorl %eax, %eax` 直接提升成 `eax = 0`。它設定的旗標被寫成 `add` 風格的旗標，夾具裡沒有任何跳躍會讀取它們。`xor` 這個慣用法在 `grade` 裡很重要，Ghidra 就是在那裡把它弄丟了。

### cltd 與 idiv

`cltd` 用 `%eax` 的符號位元填滿 `%edx`。`idivl %edi` 把 64 位元的配對 `%edx:%eax` 除以 `%edi`，商放進 `%eax`，餘數放進 `%edx`。提升器先把這個配對寫進一個名為 `dividend` 的暫存變數。這樣一來，求餘數的敘述讀到的是舊的 `%eax`，而不是剛算出來的商。在 SSA 裡，高半部會以低半部的 `signfill` 出現。化簡器把這個配對化簡成低半部，除法就變成 32 位元的 `/`。

### -O0 下的堆疊槽位

在 `-O0` 下，clang 把每個區域變數都放在堆疊框裡。`percent_change` 把 `%edi` 存到 `-0x8(%rbp)`、把 `%esi` 存到 `-0xc(%rbp)`，然後每次使用都再讀回來。提升器會留意 `pushq %rbp` 後面緊接著 `movq %rsp, %rbp` 的情形。在這段序言之後，base 為 `%rbp`、沒有 index、帶一個位移的記憶體運算元，會變成名為 `local_<hex>` 的變數。`-0x8(%rbp)` 是 `local_8`，`-0xc(%rbp)` 是 `local_c`。

堆疊框指令本身不產生 IR，對 `%rsp` 做的 `subq` 與 `addq` 也一樣。其他任何記憶體運算元都維持為 `Load` 或 `Store`。

### 重定位

`grade` 裡的 `leaq (%rip), %rcx` 在檔案中的位移是零。位於偏移 `0x36` 的重定位寫著 `R_X86_64_PC32.rodata+0x10`。連結器會把 `S + A - P` 寫進這個欄位。`S` 是 `.rodata` 的位址，`A` 是加數 `0x10`，`P` 是該欄位的位址。於是這條指令算出 `next_ip + disp = (P + 4) + S + A - P = S + A + 4`。

提升器不靠連結器，套用同樣的算術。目標偏移是加數加上從欄位到指令結尾的距離，`0x10 + 4 = 0x14`。IR 寫成 `rcx = &.rodata+0x14`，而那裡的表格存放著五個 `int` 值 `1, 2, 3, 4, 4`。

## 第 4 階段：從呼叫慣例得出參數

System V AMD64 psABI 3.2.3 節規定，INTEGER 類別的引數依序透過 `%rdi`、`%rsi`、`%rdx`、`%rcx`、`%r8`、`%r9` 傳遞。結果先放在 `%rax`，再放 `%rdx` 回傳。3.2.1 節說 `%rbp`、`%rbx` 以及 `%r12` 到 `%r15` 屬於呼叫者，必須保存。其他一切都屬於被呼叫者。

`collect_params()` 只套用一條規則：在函式裡任何寫入之前就被讀取的引數暫存器，就是參數。編號最高的這種暫存器決定參數個數，所以一個讀取 `%rsi` 卻從不讀 `%rdi` 的函式，仍然有兩個參數。`percent_change` 讀取 `%edi` 與 `%esi`，所以它有 `param_1` 與 `param_2`。`grade` 只讀 `%edi`。`total` 把 `%rdi` 當成 64 位元的基底讀取，把 `%esi` 當成 32 位元的計數讀取。

現在 Ghidra 的 `param_3` 有了解釋。`idivl` 會寫入 `%rdx`，而 psABI 允許透過 `%rax:%rdx` 回傳 128 位元的 INTEGER。在目的檔裡沒有呼叫者可以說明回傳值有多寬。Ghidra 就把兩個暫存器都留作回傳值。

在零的那條路徑上，`xorl %eax, %eax` 只寫入 `%eax`。Ghidra 在那裡把 `%rdx` 當成函式的輸入來讀，那個輸入就變成了 `param_3`。指令是對的。簽章是對指令沒有說明的部分所做的猜測。

## 第 5 階段：SSA，每個定義一個名字

提升之後，`grade` 寫了 `rax` 四次、`rcx` 三次。Cytron、Ferrante、Rosen、Wegman 與 Zadeck（1991）定義了靜態單一賦值形式。每個變數恰好被賦值一次，而匯合點上的 phi 函式會在到達該處的各個定義之間做選擇。他們的建構分兩步。5.1 節用支配邊界放置 phi 函式，5.2 節沿著支配樹走訪，重新命名每一個定義與使用。`insert_phis()` 與 `rename()` 就是照這兩節寫的。

`total` 的 SSA 列表顯示了這個建構產生的結果：

```text
block 0x44 -> 0x50
  ecx_1 = esi_0
  edx_1 = 0
  eax_1 = 0
block 0x50 -> 0x50, 0x5b
  eax_2 = phi(0x44: eax_1, 0x50: eax_3)
  rdx_2 = phi(0x44: edx_1, 0x50: rdx_3)
  flags_2 = phi(0x44: flags_1, 0x50: flags_5)
  flags_3 = add(eax_2, load32(rdi_0 + rdx_2 * 4))
  eax_3 = eax_2 + load32(rdi_0 + rdx_2 * 4)
  flags_4 = inc(rdx_2, 1)
  rdx_3 = rdx_2 + 1
  flags_5 = cmp(zext64(ecx_1), rdx_3)
  if jne(flags_5) goto 0x50 else goto 0x5b
```

暫存器的第 0 版是它在入口時的值。`esi_0` 與 `rdi_0` 是參數。迴圈標頭 `0x50` 有兩個前驅：設定區塊與它自己，所以每一個在迴圈裡有定義的變數都會在那裡得到一個 phi。`flags_2` 這個 phi 一出生就是死的。最小 SSA 會放置它，是因為 `flags` 在兩個前驅裡都有定義；第 6 階段會移除它，因為沒有任何東西讀取它。

重新命名這一步也會修正寬度。`edx_1 = 0` 是 32 位元的定義，`rdx_3 = rdx_2 + 1` 是 64 位元的，所以 phi `rdx_2` 取較寬的寬度。`cmpq %rdx, %rcx` 裡對 `%rcx` 的讀取是 64 位元，而它的定義 `ecx_1 = esi_0` 是 32 位元，所以這次使用就變成 `zext64(ecx_1)`。最終虛擬碼裡的每一個轉型都來自這一條規則。

「簡化版（lite）」指的是離開 SSA 的方式。`coalesce_webs()` 把每個 phi 和它的引數合併成一個變數，稱為一張網（web），並給這張網一個名字。對編譯器替這些函式產生的形狀來說，這樣做行得通。遇到平行複製，也就是同一個匯合點上的兩個 phi 互相交換值時，它可能會出錯，而這一課不處理那種情形。Cytron 的第 7 節描述了透過著色離開 SSA 的通用做法。

## 第 6 階段：化簡、代換、移除死碼

`optimize()` 反覆執行三個階段，直到不再有任何變化。化簡器依下列規則由下而上改寫運算式：

| 之前 | 之後 |
|---|---|
| `Cond(je, cmp(a, b))` | `a == b`，其他九個條件碼同理 |
| `Cond(jle, test(a, a))` | `a <= 0` |
| `x + (-6)` | `x - 6` |
| `trunc32(zext64(x))`，其中 `x` 為 32 位元 | `x` |
| 對 64 位元運算元做 `trunc32(a + b)` | `trunc32(a) + trunc32(b)` |
| `(signfill(x): x) / d` | 寬度 32 的 `x / d` |
| `load32(base + idx * 4)` | `base[idx]` |
| `trunc32(p >>s 34) + trunc32(p >>u 63)`，其中 `p = sext64(x) * 0x66666667` | `x / 10` |

前向代換把一個定義搬進它唯一的使用處。這條規則有三個條件。使用處在同一個區塊裡。使用處是一條敘述而不是 phi。當定義裡含有載入時，定義與使用之間沒有任何儲存或呼叫。常數或區段位址可以代換到任何地方，只有 phi 例外，因為 phi 的引數必須維持是變數，才能組成網。

死碼移除會刪掉目的地沒有任何使用、且運算式不含呼叫的賦值或 phi。各階段的順序很重要。在 `percent_change` 裡，餘數 `edx_2 = dividend_1 % edi_0` 是死的，所以它先被刪掉。這讓 `edx_1 = signfill(eax_1)` 只剩一個使用處，於是它被代換進 `dividend_1 = edx_1:eax_1`。

接著配對規則把 `signfill(eax_1):eax_1` 化簡成 `eax_1`，除法就變成 `eax_1 / edi_0`。現在 `eax_1 = esi_1 * 100` 只有一個使用處，`esi_1 = esi_0 - edi_0` 也只有一個，兩者都被搬進 return 敘述。`flags` 的定義已經被代換進分支條件，因此消失。四條指令變成一行：

```c
return (param_2 - param_1) * 100 / param_1;
```

### 0x66666667 乘法

`grade` 把分數除以 10，而 clang 沒有產生 `idiv`。它產生 `imulq $0x66666667, %rax, %rax`，接著對一份副本做 `sarq $0x22, %rcx`，然後做 `shrq $0x3f, %rax`，再把兩者相加。Granlund 與 Montgomery 的〈Division by Invariant Integers using Multiplication〉（PLDI 1994）描述了這個方法。編譯器挑選一個乘數 `m` 與一個位移量 `s`。對範圍內的每一個 `x`，`(x * m) >> s` 都必須等於 `x / d`。

這裡 `m = 0x66666667 = 1717986919`，`s = 34`。算術是對得上的：`2^34 / 10 = 1717986918.4`，取上整是 `1717986919`。誤差是 `m * 10 - 2^34 = 6`。要讓恆等式對每一個 32 位元的 `x` 都成立，誤差乘以 `2^31` 必須小於 `2^34`，所以誤差最多只能是 8。六不超過八，因此對每一個非負的 `int`，`(x * m) >> 34` 都等於 `floor(x / 10)`。

對負的 `x`，下取整是遠離零捨入，而 C 是朝零捨入。`shrq $0x3f` 取出乘積的符號位元，這個位元恰好在 `x` 為負時是 1。把它加上去就修正了捨入。

`magic_divisor(m, s)` 測試一組候選配對。它把 `d` 算成 `2^s` 除以 `m` 的整數商，然後試 `d` 與 `d + 1`。只有當 `m` 等於 `2^s / d` 的上整、而且誤差界限成立時，它才接受這個 `d`。同一個乘數搭配 `s = 33` 會得到 `d = 5`，這是對的，因為 `0x66666667` 也是 `2^33 / 5` 的上整。有一個測試會在 2,406 個值上，對照 `c_div(x, 10)` 檢查這個恆等式，其中包括 `int` 範圍的兩端。

開啟辨識時，`grade` 讀起來是 `ecx_1 = param_1 / 10 - 6;`。關閉辨識時，示範程式印出原始形式：

```c
rax_1 = (long)param_1 * 0x66666667;
ecx_1 = (int)(rax_1 >> 34) + (int)((unsigned long)rax_1 >> 63) - 6;
```

兩者都能編譯，算出的值也都一樣。保留這個開關。當你讀的是一個你沒研究過的編譯器產生的程式碼時，原始形式才是誠實的那一個。

## 第 7 階段：從使用推導型別

機器碼只有寬度，沒有型別。`infer_types()` 把三種證據轉成 C 型別。定義為 32 位元寬的網是 `int`，64 位元的網是 `long`。作為元素存取 `base[idx]` 的基底、且元素為 4 位元組的網是 `int *`。指標型別會沿著複製與 phi 傳播，所以 `-O0` 下的 `local_8 = param_1` 會讓兩者都成為 `int *`。回傳型別是 `return` 敘述裡那個值的寬度。

`total` 的結果是 `int total(int *param_1, int param_2)`。Ghidra 寫的是 `int total(long param_1,uint param_2)`。兩者都和指令一致。提升器把縮放過的載入當成指標的證據。Ghidra 保留了暫存器寬度，把存取寫成 `*(int *)(param_1 + uVar2 * 4)`。兩者都看不到 `const`，也都分辨不出 `int *` 和 `unsigned *`。

Lee、Avgerinos 與 Brumley（TIE，NDSS 2011）把型別還原表述為在一個格（lattice）上的約束求解。結果是一個上界和一個下界，而不是單一的猜測。Noonan、Loginov 與 Cok（Retypd，PLDI 2016）加入了多型與遞迴。他們回報，從編譯器留下的慣用法推得 `const` 指標標註的召回率達到 98%。這一課只採用這一系列研究裡最便宜的兩條規則，並指出它們看不到什麼。

無號算術保留在運算式裡，而不放進變數型別。`cmpl $0x4, %ecx` 之後的 `ja` 印成 `(unsigned int)ecx_1 > 4`，`shrq` 印成 `(unsigned long)rax_1 >> 63`。變數維持有號，讓讀者看到暫存器的值，以及指令把它當作無號處理的那一個地方。

## 第 8 階段：從圖做結構化

Cifuentes（1994）第 6 章把圖中的區域和高階語言的形狀做比對。先比對迴圈（6.6.1），再比對雙向條件（6.6.2），然後是 n 向條件（6.6.3）。Yakdan、Eschweiler、Gerhards-Padilla 與 Smith（NDSS 2015）走的是另一條路。他們推導出每個節點執行的條件，再從這些條件建立結構，不用固定的形狀。他們的動機來自一次測量。Hex-Rays 在一個樣本上，於 49,514 行中產生了 1,571 個 `goto` 敘述，也就是每 32 行一個，而他們的結構化在 1,530 個 coreutils 函式上一個都沒有產生。

`structure()` 是第一類方法中的一個小成員。它需要第 2 階段的兩項事實。以 `Branch` 結尾的區塊，其直接後支配者就是該條件的匯合點。回邊是指向一個支配其來源之區塊的邊。自然迴圈是那些不經過標頭就能到達回邊來源的區塊所構成的集合。

對於匯合點為 `j` 的 `Branch`：

- 如果 `j` 是跳躍目標，輸出 `if (!cond) { fallthrough region }`，然後從 `j` 繼續。
- 如果 `j` 是直落的那一側，輸出 `if (cond) { target region }`，然後從 `j` 繼續。
- 如果 `j` 是函式出口，兩個分支都會返回。把較小的分支輸出成 `if (cond) {... }`，另一個分支接在它後面，不加 `else`。這就是 `percent_change` 與 `total` 裡的提早返回。
- 否則輸出 `if (cond) { target } else { fallthrough }`，然後從 `j` 繼續。這就是 `-O0` 下的 `percent_change`：兩個分支都儲存 `local_4`，並在收尾程式碼（epilogue）匯合。

對於迴圈標頭：

- 如果標頭以一個 `Branch` 結尾，且其中一個後繼在迴圈外，輸出 `while (cond) { body }`。`-O0` 下的 `total` 就是這種形狀：標頭比較 `local_14` 與 `local_c`，並在 `jge` 時離開。
- 如果標頭同時也是帶有回邊的區塊，或者改由回邊來源（latch）離開，輸出 `do { body } while (cond);`。`-O1` 下的 `total` 就是這種形狀：區塊 `0x50` 做加法、遞增、比較，然後跳回自己。

`IndirectJump` 會結束一個區塊，而且沒有後繼。`-O0` 下的 `grade` 是一個真正的跳躍表：透過位於 `.rodata+0x0` 的五個相對偏移執行 `jmpq *%rax`，第 33 課會解析那些目標。在這裡，提升器改為印出一則註記。位於 `0x76`、`0x7f`、`0x88` 與 `0x91` 的四個區塊只能透過這個間接跳躍到達，所以沒有被提升。練習實驗會加上 `switch`。

### -O1 對 switch 做了什麼

在 `-O1` 下，clang 沒有替 `grade` 保留跳躍表。它算出 `score / 10 - 6`，並把結果當成無號數和 4 比較。然後它從位於 `.rodata+0x14`、有五個 `int` 項目的表格載入回傳值。這個無號比較用一條指令同時涵蓋了 `score / 10 < 6` 與 `score / 10 > 10`。負的差值會是一個很大的無號值，所以同一個檢查也會讓它失敗。

這張表格對商 6 到 10 存放 `1, 2, 3, 4, 4`。原本帶五個 `return` 敘述的 `switch` 變成了一個 `if` 加上一次陣列讀取。提升器輸出的正是這個樣子，並依區段偏移把表格命名為 `lookup_14`。

表格的長度是一個啟發式判斷。`table_values()` 從表格起點讀到下一個被任何 `.text` 重定位參照的 `.rodata` 偏移，或讀到區段結尾。在這個目的檔裡，下一個被參照的偏移是 `0x28`，也就是 `grade_label` 的表格，所以 `lookup_14` 有 `(0x28 - 0x14) / 4 = 5` 個項目。和 4 做的無號比較也吻合這個結果。Ghidra 同樣不知道長度。它寫的是 `*(uint *)(&DAT_001000b4 + (ulong)uVar2 * 4)`，一個位元組位址加上一個偏移，那五個值就留給讀者自己去查。

## 與 Ghidra 並排比較

示範程式會印出每一組配對。Ghidra 的文字來自 `code/fixtures/ghidra/*.json`，也就是 rea 在 2026-10-14 回傳的 Evidence 紀錄。指令是 `npx -y rea-agents@6.5.0 decompile ledger-x86_64-O1.o <function> --provider ghidra --format json`。每一筆紀錄都帶有 `confidence: observed` 與 `authority: shipped-artifact`。文字是觀察到的。文字裡的主張則是推導出來的，而紀錄並沒有說哪些是。

### percent_change

```text
lifter                                         | ghidra
-----------------------------------------------+-----------------------------------------------
int percent_change(int param_1, int param_2)   | undefined1  [16] percent_change(int param_1,int param_2,ulong param_3)
{                                              | {
  if (param_1 == 0) {                          |   long lVar1;
    return 0;                                  |   undefined1 auVar2 [16];
  }                                            |   undefined1 auVar3 [16];
  return (param_2 - param_1) * 100 / param_1;  |   if (param_1 != 0) {
}                                              |     lVar1 = (long)((param_2 - param_1) * 100);
                                               |     auVar3._0_8_ = lVar1 / (long)param_1 & 0xffffffff;
                                               |     auVar3._8_8_ = lVar1 % (long)param_1 & 0xffffffff;
                                               |     return auVar3;
                                               |   }
                                               |   auVar2._8_8_ = 0;
                                               |   auVar2._0_8_ = param_3;
                                               |   return auVar2 << 0x40;
                                               | }
```

| 差異 | 指令還是猜測 |
|---|---|
| 回傳型別 `undefined1 [16]` 對上 `int` | 猜測。`idivl` 寫入 `%rax` 與 `%rdx`，而沒有呼叫者確定回傳寬度。兩個暫存器都被保留了。 |
| `param_3` | 由第一項衍生出來的猜測。在零的那條路徑上只寫入 `%eax`，所以 `%rdx` 被當成輸入讀取。 |
| `lVar1 / (long)param_1 & 0xffffffff` 對上 `/ param_1` | 指令。`cltd` 加上 `idivl` 是對一個符號擴展的 32 位元值做 64 位元除法，再截斷成 32 位元。兩份文字描述的都是這件事。我們的版本用 `signfill` 規則把配對化簡掉了。 |
| 保留了 `lVar1 % (long)param_1` | 由回傳型別衍生。`%rdx` 裡的餘數在我們的分析中是死的，在 Ghidra 的分析中是活的。 |
| `if (param_1 != 0)`，零的情形放在它後面 | 指令順序。`je 0xd` 跳到返回零的地方。Ghidra 把有計算的分支放前面，我們把較小的分支放前面。兩者都正確。 |
| `return auVar2 << 0x40` | 猜測。一個 16 位元組的值，低半部放 `param_3`，再位移到高半部，這是反編譯器表達「`%rax = 0` 而 `%rdx` 未知」的方式。 |

`code/fixtures/ghidra/ledger-x86_64-O1.ghidra-repaired.c` 裡的修正版只改動了這個函式，測試會在 81 組輸入配對上把它和原始碼比對。

### grade

```text
lifter                                         | ghidra
-----------------------------------------------+-----------------------------------------------
static const int lookup_14[5] = {1, 2, 3, 4, 4}; | uint grade(int param_1)
int grade(int param_1)                         | {
{                                              |   uint uVar1;
  int eax_1;                                   |   uint uVar2;
  int ecx_1;                                   |   
                                               |   uVar2 = param_1 / 10 - 6;
  ecx_1 = param_1 / 10 - 6;                    |   uVar1 = -(param_1 >> 0x1f) ^ (uint)((ulong)((long)param_1 * 0x66666667) >> 0x3f);
  eax_1 = 0;                                   |   if (uVar2 < 5) {
  if ((unsigned int)ecx_1 <= 4) {              |     uVar1 = *(uint *)(&DAT_001000b4 + (ulong)uVar2 * 4);
    eax_1 = lookup_14[(unsigned long)(unsigned int)ecx_1]; |   }
  }                                            |   return uVar1;
  return eax_1;                                | }
}                                              |
```

| 差異 | 指令還是猜測 |
|---|---|
| 兩邊都是 `param_1 / 10 - 6` | 指令。兩邊都辨識出了 `0x66666667` 慣用法。 |
| `uVar1 = -(param_1 >> 0x1f) ^ (uint)(... >> 0x3f)` 對上 `eax_1 = 0` | 位於 `grade+0x1a` 的指令 `xorl %eax, %eax`。這個暫存器是零。Ghidra 把這個 `xor` 表達成 `param_1` 的符號與乘積的符號位元做互斥或，那是同一個位元的兩種寫法，而它沒有把兩者抵銷。對每一個 `int`，這個值都是 0，測試在 141 個分數上證明了這一點。相信這段文字的讀者會以為預設值取決於分數。 |
| `uVar2 < 5` 對上 `(unsigned int)ecx_1 <= 4` | 指令 `cmpl $0x4, %ecx` 接著 `ja`。條件相同。Ghidra 把 `uVar2` 定型為 `uint`，我們則在使用處轉型。 |
| `*(uint *)(&DAT_001000b4 + (ulong)uVar2 * 4)` 對上 `lookup_14[...]` | 指令加上重定位。Ghidra 載入目的檔時把 `.rodata` 放在 `0x001000a0`，所以 `0x001000b4` 就是 `.rodata + 0x14`。它套用了重定位，保留了一個位元組位址。我們替表格命名，並讀出它的五個值。 |
| 回傳 `uint` 對上 `int` | 兩邊都是猜測。指令只說了 32 位元。 |

### total

```text
lifter                                         | ghidra
-----------------------------------------------+-----------------------------------------------
int total(int *param_1, int param_2)           | int total(long param_1,uint param_2)
{                                              | {
  int eax_1;                                   |   int iVar1;
  int ecx_1;                                   |   ulong uVar2;
  long rdx_1;                                  |   
                                               |   if (0 < (int)param_2) {
  if (param_2 <= 0) {                          |     uVar2 = 0;
    return 0;                                  |     iVar1 = 0;
  }                                            |     do {
  ecx_1 = param_2;                             |       iVar1 = iVar1 + *(int *)(param_1 + uVar2 * 4);
  rdx_1 = 0;                                   |       uVar2 = uVar2 + 1;
  eax_1 = 0;                                   |     } while (param_2 != uVar2);
  do {                                         |     return iVar1;
    eax_1 = eax_1 + param_1[rdx_1];            |   }
    rdx_1 = rdx_1 + 1;                         |   return 0;
  } while ((unsigned long)(unsigned int)ecx_1 != rdx_1); | }
  return eax_1;                                |
}                                              |
```

| 差異 | 指令還是猜測 |
|---|---|
| `int *param_1` 對上 `long param_1` | 我們這邊是從 `addl (%rdi,%rdx,4), %eax` 做出的推論。Ghidra 保留了寬度。 |
| `uint param_2` 與 `(int)param_2` 對上 `int param_2` | Ghidra 選了無號，因為 `cmpq %rdx, %rcx` 比較的是零擴展後的計數。我們保留 `int`，並在比較處轉型。 |
| 兩邊都是 `do { } while` | 指令：從區塊跳回自己的 `jne 0x50`。編譯器旋轉了這個迴圈。`-O0` 的目的檔保留了 `while`。 |
| 保留 `ecx_1 = param_2` 對上 `param_2 != uVar2` | 我們的代換規則只在單一區塊內作用。複製 `movl %esi, %ecx` 在設定區塊裡，比較在迴圈裡，所以這個變數留了下來。Ghidra 則把它傳播了出去。 |
| `(unsigned long)(unsigned int)ecx_1` | 指令。`movl %esi, %ecx` 會零擴展，而 64 位元的比較讀取的是整個暫存器。 |

行為測試會不加修改地編譯 Ghidra 對 `grade` 與 `total` 的文字。它加上兩行 `typedef`，以及用 `.rodata+0x14` 處的二十個位元組定義的 `DAT_001000b4`。兩個函式在整個網格上都和原始碼一致。

## 研究怎麼說閱讀虛擬碼這件事

LLM4Decompile（EMNLP 2024）測得單用 Ghidra 在 HumanEval-Decompile 上的可重新執行率是 20.12%。大約五個函式中有一個能重新編譯，並通過基準測試附帶的斷言。用他們的 6.7B 模型精修 Ghidra 的輸出後，這個數字提高到 52.74%。DecompileBench（Findings of ACL 2025）在來自 130 個程式的 23,400 個函式上，跑了六個工業級反編譯器與六種 LLM 做法。LLM 的輸出比較好讀，但功能正確性低了 52.2%。

Liu、Raff 與 Micinski（arXiv 2609.05370，2026 年 9 月）解釋了這個落差。他們使用了 300 個 GitHub 函式庫函式與 287 個以 CVE 為根據的函式。最強的精修模型把 Ghidra 的建置成功率從 75% 提高到 90%，而行為相符率卻從 74% 掉到 62%。通過基準測試所有測試的候選版本，在模糊測試的輸入上仍然出現分歧。這在八個系統中有 4.9% 的案例發生，其中一個系統最高達 13%。最多有十分之一的已揭露漏洞從精修後的程式碼中消失了。

他們追查到的原因很單純。捏造出來的欄位、型別、被呼叫者與防護條件，取代了反編譯器原本留在文字中、看得見的未知。

這就是為什麼提升器印出 `(unsigned long)(unsigned int)ecx_1`，而不是一個比較漂亮的名字。它對無法解析的跳躍印出一則註記，而不是一個 `switch`；它印出 `lookup_14`，而不是模型會捏造出來的標籤。每一行都有一段你可以在 `code/main.py` 裡讀到的推導。Ghidra 的 `undefined1 [16]` 很醜，但很誠實。精修模型那個乾淨的 `int percent_change(int, int)` 是對的，卻對得沒有道理。同一個模型在下一個函式上，就會產生一個乾淨但錯誤的簽章。

## 動手實作

執行示範程式：

```bash
cd phases/13-tools-and-protocols/34-lifting-to-pseudocode
python3 code/main.py
```

示範程式會解碼 `-O1` 目的檔的全部四個函式，並把每一條指令和已提交的 `llvm-objdump` 文字比對。對 `percent_change`、`grade` 與 `total`，它會印出 SSA 之前的 IR、帶 phi 函式的 SSA 列表，以及並排在 Ghidra 文字旁邊的虛擬碼。接著它印出關閉除法辨識的 `grade`、`percent_change`、`total` 與 `grade_label` 的 `-O0` 版本，以及一份摘要：

```json
{
  "functions": ["grade", "grade_label", "percent_change", "total"],
  "instructions": 56,
  "blocks": {"percent_change": 3, "grade": 3, "total": 5, "grade_label": 4},
  "phis": {"percent_change": 0, "grade": 1, "total": 2, "grade_label": 1},
  "objdumpDifferences": 0
}
```

依這個順序閱讀 `code/main.py`：

1. `read_object()` 讀取 ELF64 可重定位目的檔的區段標頭、符號表，以及 `.rela` 區段。
2. `decode_one()` 與 `render_att()` 解碼一條指令，並以 `llvm-objdump` 的方式印出來。
3. `build_blocks()`、`immediate_dominators()` 與 `dominance_frontiers()` 建立圖的各項事實。
4. `lift_insn()` 把一條指令轉成 IR 敘述，並解析重定位。
5. `insert_phis()` 與 `rename()` 建立 SSA，並插入寬度轉型。
6. `make_simplifier()`、`substitute_once()` 與 `remove_dead_code()` 在 `optimize()` 裡執行。
7. `collect_params()`、`coalesce_webs()` 與 `infer_types()` 替網命名並決定型別。
8. `structure()` 搭配 `post_dominators()` 與 `natural_loops()` 輸出 C 的函式本體。
9. `lift_function()` 把各階段串起來，`lift_all()` 則帶著被呼叫者的簽章提升整個目的檔。

## 框架應用

要提升你自己目的檔裡的函式，用 `clang -target x86_64-unknown-linux-gnu -c` 建置它，然後呼叫 `lift_all(read_object(path))`。當解碼器丟出 `DecodeError` 時，從訊息中讀出操作碼位元組，到 SDM 的操作碼對照表裡找到它。然後在檔案頂端的表格加入一個項目。當提升器因某個助憶符而丟出例外時，在 `lift_insn()` 加一條規則。當結構化器輸出 `goto` 時，用 `IrPrinter` 印出圖，判斷缺的是哪一條形狀規則。每一項新增都很小，而且每一項都會由現有的測試對照 `llvm-objdump` 或 clang 檢查。

如果有安裝 Ghidra，就對同一個函式執行 rea，把兩份文字並排。在你相信任何一份文字之前，先把差異表填好。背後有指令的差異是呈現方式的選擇。背後沒有指令的差異是猜測，而猜測可能出現在任何一邊。

## 互動實驗

### 實驗 A：一個函式走過五個階段

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/34-lifting-to-pseudocode/code
python3 -q
```

執行：

```python
from main import *
obj = read_object(FIXTURES / "ledger-x86_64-O1.o")
lifted = lift_function(obj, "percent_change")
for insn in lifted.decoded: print(f"0x{insn.address:x}: {insn.raw.hex(' ')}  {insn.att()}")
print(lifted.ir_text)
print(lifted.ssa_text)
print(lifted.pseudocode)
```

跟著 `%esi` 從 `subl %edi, %esi` 走到 `esi_1 = esi_0 - edi_0`，再走到 `(param_2 - param_1)`。位元組 `fe` 是這條 `subl` 的 ModR/M，其中 `mod = 11`、`reg = edi`、`r/m = esi`。

### 實驗 B：除法慣用法

```python
print(lift_function(obj, "grade", recognize_division=False).pseudocode)
print(magic_divisor(0x66666667, 34), magic_divisor(0x66666667, 33), magic_divisor(0x66666667, 31))
```

第一行印出原始的乘法與位移。第二行印出 `10 5 None`。想清楚為什麼同一個乘數少一次位移就變成除以 5，以及為什麼位移 31 會違反誤差界限。

### 實驗 C：一個新的目的檔讓解碼器停下來

用 `-O2` 建置夾具並提升它：

```bash
clang -target x86_64-unknown-linux-gnu -O2 -fno-asynchronous-unwind-tables -c fixtures/ledger.c -o "$TMPDIR/ledger-O2.o"
python3 -c 'from main import *; from pathlib import Path; import os; lift_all(read_object(Path(os.environ["TMPDIR"]) / "ledger-O2.o"))'
```

解碼器在 `0x56` 停下，訊息是 `opcode 81 is outside the fixture subset`。操作碼 `81` 是帶 32 位元立即值的第 1 組形式。這條指令是 `andl $0x7ffffff8, %edx`，clang 在 `total` 的向量化迴圈裡用了它。在 `decode_one()` 裡 `0x83` 的旁邊加上它，重新執行，記下接著是哪個操作碼讓你停下來。這個子集一次長一個項目，而每個項目都會對照 `llvm-objdump` 檢查。

### 實驗 D：Ghidra 在 grade 裡的預設值

```python
print(ghidra_pseudocode("grade"))
for score in (-25, 0, 59, 60, 100, 115):
    sign = -(score >> 31)
    product_sign = ((score * 0x66666667) & ((1 << 64) - 1)) >> 63
    print(score, sign ^ product_sign)
```

每一列都印出 0。Ghidra 的 `uVar1` 運算式是正確的，但讀不懂，而指令 `xorl %eax, %eax` 用兩個位元組就說清楚了。

## 練習實驗

替 `-O0` 下的 `grade` 加上 `switch` 還原。

需求：

- 讀取 `ledger-x86_64-O0.o` 中 `.rela.rodata` 的五筆重定位，每一筆都是 `R_X86_64_PC32.text+offset`，並從位於 `.rodata+0x0` 的表格算出五個 case 目標。
- 在 IR 加入一個 `Switch` 終止敘述，帶有索引運算式、目標清單，以及來自載入表格之前那條 `ja` 的預設目標。
- 讓 switch 區塊對每個目標各有一個後繼，使支配者、後支配者與 SSA 都能繼續運作。
- 輸出 `switch (local_10) { case 0:... }`，每個目標一個 `case`，共用的收尾程式碼放在匯合點之後。
- 對任何你無法界定表格範圍的間接跳躍，保留那則註記。
- 用 clang 編譯結果，並在測試中的分數網格上和原始碼比對。

成功的標準是：`-O0` 下的 `grade` 與 `-O1` 下的 `grade` 在整個網格上產生相同的輸出，只有一個 `switch`，而且沒有 `goto`。

## 評分實驗

關於這一課夾具的五個問題。用你打造的程式碼找出每個答案，然後寫進 `code/lab_answers.json`。數字寫成數字，或寫成像 `"0x40"` 這樣的十六進位字串；清單寫成 JSON 清單。

1. `t1`：呼叫慣例在 -O1 下給 percent_change 的參數。
2. `t2`：-O1 下 total 的 SSA 形式中的 phi 函式。
3. `t3`：magic_divisor 對 0x66666667 搭配位移 34 找出的除數。
4. `t4`：-O1 下 percent_change 虛擬碼的最後一條敘述，寫成一行文字。
5. `t5`：-O1 下 total 的 param_1 還原出來的 C 型別。

檢查你的答案：

```bash
cd phases/13-tools-and-protocols/34-lifting-to-pseudocode
python3 code/lab.py
```

檢查器會在已提交的夾具上，用 `code/main.py` 算出每一個預期值。它對每個任務印出 `PASS`、`FAIL` 或 `TODO` 以及一個分數，只有五題全部通過時才以 0 結束。`python3 code/lab.py my-answers.json` 會檢查另一個檔案。`code/tests/test_lab.py` 證明檢查器會接受正確答案，並拒絕錯誤答案。

### 看它實際運作

[Inside a Decompiler](https://aiengineeringfromscratch.com/inside-a-decompiler?opt=O0) 這台機器把這一課跑成它的提升壓床、型別插銷、結構化治具與印表機，用的就是 `code/main.py` 印出的 IR、SSA 與虛擬碼。這個連結開啟的是 `-O0` 目的檔：三個堆疊槽位變成區域變數，治具為了 if/else 把兩片夾爪都合上。

## 產出物

這一課產出 `outputs/skill-lifting-to-pseudocode.md`。用它來提升一個函式，讓每一行都有推導，並對照反編譯器的文字填寫差異表。這份產出物要求提供參考反組譯、重定位、呼叫慣例、編譯檢查、行為比對，以及每一條不同的行各自的判定。

## 驗證成果

執行示範程式與確定性測試組：

```bash
cd phases/13-tools-and-protocols/34-lifting-to-pseudocode
python3 code/main.py
python3 -m unittest discover -s code/tests -v
```

這個測試組有 25 個測試。驗證證明了：

- 解碼器在兩個目的檔的每一條指令上都和已提交的 `llvm-objdump` 文字一致，若有安裝 `llvm-objdump`，也和即時執行的結果一致
- REX、ModR/M、SIB，以及 `leaq (%rip), %rcx` 的位移欄位偏移，都依 SDM 的描述解碼
- 子集之外的操作碼會丟出 `DecodeError`，而不是用猜的
- ELF 讀取器列出四個函式與三筆 `.text` 重定位
- `total` 有五個區塊，`0x44` 支配 `0x50`，而 `0x50` 是以自己為本體的迴圈標頭
- `%rdi` 與 `%rsi` 變成 `param_1` 與 `param_2`，且 `total` 裡的 `param_1` 是 `int *`
- `test` 與 `cmp` 搭配 `je`、`jle`、`ja` 與 `jge`，分別變成 `==`、`<=`、無號的 `>` 與 `<`
- SSA 在 `total` 的迴圈標頭放了兩個活的 phi 函式，在 `percent_change` 裡一個都沒有放
- `percent_change`、`grade` 與 `total` 的虛擬碼與預期的文字相同
- `grade` 在開啟辨識時讀作 `param_1 / 10 - 6`，關閉辨識時則是原始的乘法
- `0x66666667` 搭配位移 34 是除以 10，搭配位移 33 是除以 5，且恆等式在網格上成立
- `-O0` 下的堆疊槽位變成 `local_4`、`local_8`、`local_c`，而框指標從不出現
- 透過重定位讀到 `.rodata+0x14` 處的表格為 `1, 2, 3, 4, 4`
- `-O0` 下 `grade` 裡的間接跳躍會被回報，連同它那四個未提升的區塊
- Ghidra 夾具含有 16 位元組的回傳值、`param_3`、未化簡的 `xor`，以及 `long param_1`
- 輸出的六個單元都能以 `clang -std=c11 -Wall -Werror` 針對 `x86_64-unknown-linux-gnu` 編譯
- 提升出來的函式、修正後的 Ghidra 文字與原始碼，在輸入網格上印出相同的 232 行

## 生產環境的失敗模式

| 失敗 | 粗淺的解讀會回報什麼 | 推導必須呈現什麼 |
|---|---|---|
| 反編譯器把回傳值加寬 | 「回傳一個 16 位元組的 struct」 | `idivl` 寫入 `%rdx`，而沒有呼叫者確定寬度 |
| 反編譯器多加了一個參數 | 「接收三個引數」 | 這個暫存器只在一條路徑上被讀取，原因是回傳寬度是猜的 |
| 慣用法沒被辨識出來 | 「乘以一個魔術常數」 | 乘數是 `2^s / d` 的上整，且誤差界限成立 |
| 慣用法被辨識出來，卻弄丟了一個 `xor` | 「預設值取決於輸入」 | `xorl %eax, %eax` 寫入零，同一個位元的兩種寫法互相抵銷 |
| 指標被定型為整數 | 「接收一個 long」 | 從該暫存器做 4 位元組的縮放載入，就是指標的證據 |
| 表格長度未知 | 「讀到表格外面去了」 | 由下一個被參照的偏移或區段結尾界定，而範圍檢查與之吻合 |
| 誤讀迴圈形狀 | 「while 迴圈」 | 標頭沒有出口，回邊來源往回跳，所以是 `do while` |
| 間接跳躍用猜的 | 「有五個 case 的 switch」 | 目標來自 `.rela.rodata`，否則就把這個跳躍回報為未解析 |
| 跨過儲存做代換 | 「一個運算式」 | 把載入的值移過一次儲存或呼叫，會改變意義 |
| 精修模型改寫了文字 | 「能編譯，看起來也對」 | 建置率上升、行為相符率下降，捏造的防護條件取代了看得見的未知 |
| 解碼器猜測未知的操作碼 | 「反組譯看起來沒問題」 | 附上位址與位元組的 `DecodeError`，然後新增一個對照 `llvm-objdump` 檢查過的表格項目 |

## 維運準則

把虛擬碼當成一段你沒看過的推導。用一個你讀得懂的提升器，從指令把它重現出來。把兩份文字並排，對每一條不同的行，寫下背後的指令或猜測。手上有原始碼時，兩份都編譯，兩份都對照原始碼執行。背後沒有指令的那一行，不管讀起來多乾淨，都還是一個猜測。

## 延伸閱讀

- [Intel SDM 第 2 卷第 2 章，Instruction Format](https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html)
- [System V AMD64 psABI 3.2 節，Function Calling Sequence](https://gitlab.com/x86-psABIs/x86-64-ABI)
- [Cytron et al., Efficiently Computing Static Single Assignment Form and the Control Dependence Graph, TOPLAS 1991](https://doi.org/10.1145/115372.115320)
- [Cooper, Harvey, Kennedy, A Simple, Fast Dominance Algorithm, 2001](https://www.cs.tufts.edu/~nr/cs257/archive/keith-cooper/dom14.pdf)
- [Cifuentes, Reverse Compilation Techniques, PhD thesis, QUT 1994](https://eprints.qut.edu.au/36820/)
- [Yakdan et al., No More Gotos, NDSS 2015](https://www.ndss-symposium.org/ndss2015/ndss-2015-programme/no-more-gotos-decompilation-using-pattern-independent-control-flow-structuring-and-semantics/)
- [Granlund, Montgomery, Division by Invariant Integers using Multiplication, PLDI 1994](https://doi.org/10.1145/178243.178249)
- [Lee, Avgerinos, Brumley, TIE, NDSS 2011](https://www.ndss-symposium.org/ndss2011/tie-principled-reverse-engineering-of-types-in-binary-programs/)
- [Noonan, Loginov, Cok, Polymorphic Type Inference for Machine Code, PLDI 2016](https://arxiv.org/abs/1603.05495)
- [LLM4Decompile, EMNLP 2024](https://arxiv.org/abs/2403.05286)
- [DecompileBench, Findings of ACL 2025](https://aclanthology.org/2025.findings-acl.1194/)
- [Liu, Raff, Micinski, When LLM Decompilers Recompile More and Preserve Less, 2026](https://arxiv.org/abs/2609.05370)
- [rea 6.5.0 Ghidra provider 說明](https://github.com/morluto/rea/blob/rea-agents-6.5.0/docs/ghidra-provider.md)
- 本課所描述的 rea 6.5.0 原始碼，標籤為 `3b79af2`：`src/domain/functionComparisonDimensions.ts`、`website/evidence/dx-ball-sound-pan.md`。
