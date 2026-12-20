# 編譯器慣用模式：最佳化對你的程式碼做了什麼，以及如何把它讀回來

> 最佳化編譯器會把原始碼結構換成更便宜的指令形狀。每一種形狀都有推導過程，這一課要做的辨識器會把推導反過來跑，再拿原始碼來核對。

**類型：** 實作
**程式語言：** Python, TypeScript, C, x86-64 assembly, AArch64 assembly
**先修單元：** 階段 13 · 33（反組譯與控制流程）、階段 13 · 34（提升為虛擬碼）、階段 13 · 38（呼叫慣例）
**時間：** 約 150 分鐘

## 學習目標

- 用 Granlund-Montgomery 界限，推導出除以任意常數所需的魔術數字與位移量，並從 clang 產生的常數反推出除數。
- 說出 LLVM 降低（lower）一個 `switch` 的五種方式，並從目的檔讀出項目數、表格位置與表格項目。
- 把一個向量化迴圈讀成 lane、累加器、每次迭代處理的元素數、迭代次數遮罩、歸約與餘數迴圈。
- 辨認尾呼叫、被內嵌的被呼叫函式、無分支選擇，以及變成 `memset` 或 `memcpy` 的迴圈。
- 在 x86-64 與 AArch64 上、從 `-O0` 到 `-O3`，回報每一個慣用模式的證據指令與解碼後的原始碼形式。
- 把結果跟 Ghidra、angr、radare2、rizin 與 lldb 對同一批位元組的顯示做比較。

## 問題所在

你用 `-O2` 編譯了 `idioms.c`，然後問一個代理 `div7u` 在做什麼。代理讀到 `imulq $0x24924925, %rax, %rax`，回答說這個函式乘以 613566757、位移、再相加。每個字都對。但這個函式計算的是 `x / 7`。

同一個目的檔裡，還有一個七個 case 卻完全沒有跳躍的 `switch`、一個五個 case 而且是跳躍表的 `switch`、一個兩個 case 而且是一條 `sete` 加一條 `cmovne` 的 `switch`，以及一個對 `n` 個整數跑的迴圈：它每次迭代用兩個 `xmm` 暫存器處理八個整數，再用第二個迴圈收尾剩下的部分。在 `-O0` 下，同一份原始碼產生的是 `divl`、七個項目的跳躍表，以及一個純量迴圈。在 `-O1` 下，七個 case 的 switch 變成一張值的表格，向量迴圈則還不存在。

這些形狀就是慣用模式（idiom）。編譯器依據一條你可以在它的原始碼裡讀到的規則產生每一種形狀，而每一種形狀都能解碼回它原本的結構。解碼是算術，而算術可以核對。第 34 課證明過其中一個：乘以 `0x66666667`。這一課要為全部的慣用模式做出辨識器，拿它跑我們自己程式碼的 18 個建置，並對照 C 原始碼驗證全部 373 筆回報。

```figure
re-39-idioms-by-level
```

## 慣用模式是一個帶有推導的形狀

慣用模式是編譯器為一個原始碼結構產生的一串指令。有三件事讓它可以被辨認：它有固定的形狀；運算元帶著推導可以預測的常數；而且這個形狀跟程式設計師手寫的樣子不同。

`code/main.py` 裡的辨識器處理的是 `llvm-objdump -d -r` 的文字輸出，第 33 課已經把它確立為指令邊界的標準答案（oracle）。它把每個函式解析成指令，每條指令有位址、位元組、助憶符、運算元，以及緊跟在後的重定位那一行。它只從目的檔讀兩樣東西：`.rodata` 的位元組（值的表格放在這裡），以及 `.rela.rodata` 的項目（連結之前，跳躍表的目標放在這裡）。

每一次偵測都是一筆 `Idiom` 紀錄，帶有 `kind`、解碼後的 `source` 形式、一串 `evidence` 位址、一個 `detail` 字典，以及一個 `verified` 旗標。這個旗標來自 C 原始碼。`parse_source()` 讀取 `idioms.c`，找出每個函式，並擷取 `/` 與 `%` 之後的除數、`*` 之後的乘數、`switch` 的 case 與它們的值、`? :` 運算子、`for` 迴圈，以及被呼叫的函式。當一個除法慣用模式的除數出現在該函式的除法清單裡，它就算驗證通過。當一張查找表的項目與 case 值相符（允許差一個常數倍數），它就算驗證通過。當被呼叫的函式確實在原始碼裡被呼叫，一個尾呼叫就算驗證通過。示範報告最後有一份 `unverified` 清單，而測試套件會斷言這份清單在全部 18 個建置上都是空的。

解碼需要名字。辨識器會對每個函式的基本區塊，依清單順序跑一個小型的符號求值器，並把原始碼裡的參數名稱放進第 38 課講過的 System V 與 AAPCS64 慣例的參數暫存器裡。堆疊槽位以它們的運算元文字來追蹤，所以 `-O0` 的程式碼可以穿過它的溢出（spill）讀下去。在每個區塊的入口，前驅區塊的狀態會被合併；兩邊不同的地方，由較早的慣用模式指定的名字勝過常數。這就是 `digest` 裡的 `cmovll %edx, %eax` 會讀回成 `sum % 10 < 5 ? sum % 10 : 5` 的原因：迴圈慣用模式把累加器命名為 `sum`，除法慣用模式把它的商命名為 `sum / 10`，取餘數慣用模式把它的結果命名為 `sum % 10`。原始碼寫的是 `rem > 5 ? 5 : rem`。兩個運算式都取 `rem` 與 5 中較小者，而在 `rem == 5` 時兩者結果一致。

## 除以常數

Granlund 與 Montgomery 在〈Division by Invariant Integers using Multiplication〉（PLDI 1994）中，把 `n / d` 換成一次乘法加一次位移。選一個位移量 `s` 與一個乘數 `m = ceil(2^s / d)`。只要誤差 `e = m * d - 2^s` 夠小，那麼對範圍內的每個 `n`，`floor(n * m / 2^s)` 都等於 `floor(n / d)`。對無號 32 位元的 `n`，界限是 `e <= 2^(s - 32)`。對 `|n| < 2^31` 的有號 `n`，界限是 `e <= 2^(s - 31)`，並且當 `n` 為負時，符號修正會加 1，因為對負的商來說，floor 會朝錯的方向捨入。

`main.py` 裡的 `magic_numbers(d, bits, signed)` 從 32 開始往上搜尋 `s`，回傳第一組滿足界限的配對。這個搜尋重現了 clang 在測試資料（fixture）中產生的每一個常數。

### 手算無號除以 10

`2^35 / 10 = 3435973836.8`。取上整數是 `3435973837 = 0xCCCCCCCD`。誤差是 `0xCCCCCCCD * 10 - 2^35 = 2`，而 `s = 35` 時的界限是 `2^3 = 8`。在 `s = 34` 時，誤差會是 6，界限卻是 4，所以 35 是最小的位移量。用 `n = 123` 驗算：`123 * 3435973837 = 422624781951`，而 `422624781951 >> 35 = 12`。

clang 在 x86-64 上以 `-O2` 為 `div10u` 產生的正是這個：

```text
       0: 89 f9                        	movl	%edi, %ecx
       2: b8 cd cc cc cc               	movl	$0xcccccccd, %eax
       7: 48 0f af c1                  	imulq	%rcx, %rax
       b: 48 c1 e8 23                  	shrq	$0x23, %rax
```

`0x23` 就是 35。`movl %edi, %ecx` 把 32 位元的參數零擴展到一個 64 位元暫存器，這是無號的形式。辨識器從餵給雙運算元 `imulq` 的那條 `movl $imm` 讀出乘數，讀出位移量，然後呼叫 `divisor_from_magic(0xCCCCCCCD, 35)`。這個函式會試 `2^35 // m = 10` 與 11，並接受 10，因為 `magic_numbers(10)` 會給回同樣的乘數與位移量。

在 AArch64 上，同一個函式是 `mov w8, #0xcccd; movk w8, #0xcccc, lsl #16; umull x8, w0, w8; lsr x0, x8, #35`。常數分成兩個 16 位元的半段載入，乘法是 `umull`，位移量則以十進位書寫。辨識器把兩個半段組起來，回報同樣的除數。

### 手算無號除以 7，帶加法修正

`2^35 / 7 = 4908534052.57`。取上整數是 `4908534053 = 0x124924925`，需要 33 個位元。誤差是 3，界限是 8，所以位移量是 35，更小的位移量都不行。32 位元的乘法裝不下這個乘數，所以編譯器乘上低 32 位元 `0x24924925`，再用一段固定的序列把被除數加回來：

```text
      32: 48 69 c0 25 49 92 24         	imulq	$0x24924925, %rax, %rax
      39: 48 c1 e8 20                  	shrq	$0x20, %rax
      3d: 29 c7                        	subl	%eax, %edi
      3f: d1 ef                        	shrl	%edi
      41: 01 f8                        	addl	%edi, %eax
      43: c1 e8 02                     	shrl	$0x2, %eax
```

把它讀成 `t = (n * 0x24924925) >> 32`，接著 `q = (((n - t) >> 1) + t) >> 2`。總位移量是 `32 + 1 + 2 = 35`。用 `n = 100`：`t = 14`、`(100 - 14) >> 1 = 43`、`43 + 14 = 57`、`57 >> 2 = 14`。辨識器在一次 32 位元位移之後，偵測到 `sub`、`shr`、`add`、`shr` 這條尾巴，把 `2^32` 加回乘數，就還原出 7。`evaluate_division()` 會執行這段一模一樣的序列，測試則在 32 位元的邊界值上拿它跟 `n // 7` 比對。AArch64 的形式是 `sub w9, w0, w8; add w8, w8, w9, lsr #1; lsr w0, w8, #2`，少一條指令，因為帶位移的加法本身就是一條指令。

### 手算有號除以 3

`2^32 / 3 = 1431655765.33`，取上整數 `1431655766 = 0x55555556`，誤差 2，而 `s = 32` 時的有號界限是 `2^1 = 2`。界限剛好成立、毫無餘裕，所以位移量是 32，clang 使用 `shrq $0x20`。用 `n = -7`：乘積是 `-10021590362`，算術右移 32 得到 `-3`，符號位元被設起來，所以修正加 1，結果是 `-2`，也就是 C 語言裡的 `-7 / 3`。有號的測試資料 `div10s` 與 `div3s` 都帶著這個修正：對乘積的一份副本做 `shrq $0x3f`，接著 `addl`。

### 常數不代表什麼

光看乘數，叫不出除數。`0x66666667` 配位移 34 是 10。同一個乘數配位移 33 是 5，就像第 34 課示範的。因此辨識器一定把乘數跟總位移量配成一對，而 `clangMatchesAlgorithm` 欄位記錄這一對是否就是搜尋所產生的那一對。2 的冪次從不使用乘法。`magic_numbers()` 會拒絕它們，因為編譯器改用帶符號偏差的位移，下一節的 `mod8s` 會展示這個形狀。

### 慣用模式屬於指令選擇器

在 `-O0` 下，`div10u` 是 `movl $0xa, %ecx; xorl %edx, %edx; divl %ecx`。`div10s` 是 `cltd; idivl %ecx`。在同一個目的檔裡，`digest` 卻用 `imulq $0x66666667` 把它的迴圈總和除以 10。一個旗標就能解釋這個差異。測試資料 `idioms-x86_64-nofastisel-O0.o` 是用 `-O0 -mllvm -fast-isel=false` 建置的，在它裡面每個除法都是乘法，包括 `div10u` 用的 `movl $0xcccccccd, %ecx; imulq %rcx, %rax; shrq $0x23`。硬體除法是快速指令選擇器（fast instruction selector）在 `-O0` 下的選擇。乘法則是 SelectionDAG 的降低結果，也就是 LLVM 的 `UnsignedDivisionByConstantInfo` 與 `SignedDivisionByConstantInfo` 產生的東西。`digest` 裡放著這個除法的區塊同時也放著一個 `switch`，而那個區塊交給了 SelectionDAG。辨識器會回報兩種形式，`hardware idivl` 與 `magic multiply`，圖中也展示了這個混合的 `-O0` 函式。

## 取餘數跟著商走

`x % d` 就是 `x - (x / d) * d`。編譯器用上面的慣用模式算出商，乘回去，再相減。在 x86-64 上，乘回 10 是 `addl %ecx, %ecx; leal (%rcx,%rcx,4), %ecx`，也就是 `2 * q * 5`。在 AArch64 上這只是一條指令 `msub w0, w8, w9, w0`，它在 `w9 = 10` 的情況下計算 `w0 - w8 * w9`。辨識器沿著複製操作追蹤商所在的暫存器，透過 `add`、`lea`、`shl` 與 `imul` 追蹤累積的倍數，當倍數等於除數時就接受那條 `sub`。

當同一個商還餵給另一個運算式時，兩個慣用模式都會留在報告裡。在 `-O1` 下，編譯器在 `digest` 裡只算一次 `sum / 10`，同時拿它當 `switch` 的索引與取餘數用。在 x86-64 上，它甚至把商合併了兩次：取餘數用 `leal (%rax,%rsi), %edi`，switch 用 `addl %esi, %eax`。辨識器回報一個除法與一個取餘數，並把商標記為共用。如果報告在這裡漏掉了除法，`switch` 的索引就會變得讀不懂。

有號數除以 2 的冪次取餘數有它自己的形狀，因為商從頭到尾都沒被算出來：

```text
      92: 8d 48 07                     	leal	0x7(%rax), %ecx
      95: 85 ff                        	testl	%edi, %edi
      97: 0f 49 cf                     	cmovnsl	%edi, %ecx
      9a: 83 e1 f8                     	andl	$-0x8, %ecx
      9d: 29 c8                        	subl	%ecx, %eax
```

對負的 `x`，程式碼會在做遮罩之前先加上偏差 7，讓截斷依 C 的規定朝零捨入。遮罩後的值是 `x` 捨入到 8 的倍數，相減之後剩下的就是 `x % 8`。AArch64 用 `negs w8, w0; and w9, w0, #0x7; and w8, w8, #0x7; csneg w0, w9, w8, mi` 完成：同時遮罩 `x` 與 `-x`，再依符號挑一個並取負。Ghidra 為此命名的規則是 `RuleSignMod2nOpt`，說明寫著「Convert INT_SREM forms: `(V + (sign >> (64-n)) & (2^n-1)) - (sign >> (64-n)) => V s% 2^n`」。

在 `-O0` 下，AArch64 把取餘數寫成 `sdiv w9, w8, w10; mul w9, w9, w10; subs w0, w8, w9`。辨識器也接受這種形式，並回報 `hardware sdiv + mul + subs`。

## 降低 switch 的五種方式

LLVM 在兩個地方決定一個 `switch` 的形狀。`SimplifyCFG::simplifySwitchLookup` 在 `-O1` 以上執行，當一個 switch 的所有 case 都產生常數、case 至少有三個，而且目標平台能建立查找表時，它會把這個 switch 變成一張值的表格。它的表格種類有 `SingleValueKind`、`LinearMapKind`、`BitMapKind` 與 `ArrayKind`。`-O0` 的管線從不執行這個 pass。剩下的 switch 會在指令選擇階段來到 `SwitchLowering::findJumpTables`：當一個群集至少有 `min-jump-table-entries` 個項目（預設 4 個）而且夠密集時，它就建立跳躍表，密集的條件是 `NumCases * 100 >= Range * MinDensity`，其中 `jump-table-density` 對一般函式是 10，在 `-Os` 下是 40。剩下的則變成在 case 常數上的二分搜尋，由 `splitWorkItem` 選擇樞紐（pivot）。測試資料裡每一種結果各有一個函式。

| 函式 | 原始碼 | `-O0` x86-64 | `-O2` x86-64 | `-O2` AArch64 |
|---|---|---|---|---|
| `linear_switch` | case 0 到 6 回傳 10 到 70 | 跳躍表，7 個項目 | 線性映射 `10*k + 10`，預設 -1 | `madd` 與 `csinv` |
| `table_switch` | case 0 到 6 回傳 10 到 60，然後 71 | 跳躍表，7 個項目 | 查找表位於 `.rodata+0x28` | 查找表位於 `.rodata+0x0` |
| `call_switch` | case 0 到 4 呼叫五個指標之一 | 跳躍表，5 個項目 | 跳躍表，5 個項目 | 比較樹，樞紐 1 |
| `sparse_switch` | case 1、100、10000、1000000、100000000 | 比較鏈 | 比較樹，樞紐 9999 | 比較樹，樞紐 9999 |
| `two_cases` | case 3 與 4 回傳 7 與 9 | 比較鏈 | 選擇鏈 `k != 3 ? (k == 4)*9 : 7` | 兩條 `csel` |

### 從目的檔讀出查找表

`-O2` 下的 `table_switch`：

```text
      d0: b8 ff ff ff ff               	movl	$0xffffffff, %eax
      d5: 83 ff 06                     	cmpl	$0x6, %edi
      d8: 77 0c                        	ja	0xe6 <table_switch+0x16>
      da: 89 f8                        	movl	%edi, %eax
      dc: 48 8d 0d 00 00 00 00         	leaq	(%rip), %rcx
		00000000000000df:  R_X86_64_PC32	.rodata+0x24
      e3: 8b 04 81                     	movl	(%rcx,%rax,4), %eax
      e6: c3                           	retq
```

邊界檢查 `cmpl $6; ja` 代表有 7 個有效項目。重定位的加數 `0x24`，加上 RIP 相對欄位本身的 4 個位元組，把表格定位在 `.rodata+0x28`，這是第 33 課推導出的規則。那裡的位元組是 `0a 00 00 00 14 00 00 00 ...`，所以項目是 `[10, 20, 30, 40, 50, 60, 71]`，正好等於原始碼的 case 值。組譯器在 `.s` 檔裡把這張表命名為 `.Lswitch.table.table_switch`，並附上註解 `@switch.table.table_switch`。到了目的檔裡，只剩下重定位與位元組。這裡沒有跳躍，所以控制流程圖只有三個區塊。

AArch64 的形式用 `adrp x8` 與 `add x8, x8, #0x0` 組出表格位址，兩條指令各自帶著一個指向 `.rodata` 的重定位，再用 `ldr w0, [x8, w0, uxtw #2]` 載入。辨識器從 `add` 的重定位讀出加數。

### 完全沒有表格的線性映射

`linear_switch` 對 0 到 6 的 `k` 回傳 `10 * (k + 1)`。`simplifySwitchLookup` 偵測到這個仿射關係，於是產生算術：

```text
      b0: 83 ff 07                     	cmpl	$0x7, %edi
      b3: 8d 04 bf                     	leal	(%rdi,%rdi,4), %eax
      b6: 8d 4c 00 0a                  	leal	0xa(%rax,%rax), %ecx
      ba: b8 ff ff ff ff               	movl	$0xffffffff, %eax
      bf: 0f 42 c1                     	cmovbl	%ecx, %eax
```

求值器把 `leal (%rdi,%rdi,4)` 讀成 `5*k`，把 `leal 0xa(%rax,%rax)` 讀成 `10*k + 10`，再把 `cmpl $7` 之後的 `cmovb` 讀成 `k < 7 ? 10*k + 10 : -1`。辨識器接著拿這個公式對照每一個原始碼 case，並把這個慣用模式標記為已驗證。AArch64 用 `madd w8, w0, w8, w9` 與 `csinv w0, w8, wzr, lo` 得到同一個運算式，其中搭配 `wzr` 的 `csinv` 會在預設路徑上產生 `-1`。

### 從重定位讀出跳躍表

`-O2` 下的 `call_switch`，就是第 33 課在 `-O0` 的 `grade` 裡還原出的那個形狀：`cmpl $4; ja`、一條指向 `.rodata-0x4` 的 `leaq`、對一個 4 位元組項目做 `movslq`、`addq`，以及 `jmpq *%rax`。五個項目是 `.rela.rodata` 裡的重定位，而 `target = addend - 4k` 給出 `0x10c, 0x107, 0x10e, 0x110, 0x109`，也就是五個不同的區塊，每個都透過一個函式指標做尾跳躍。`dispatch` 測試資料把這個規模擴大到 16 個 case：在 x86-64 上是 16 筆重定位項目；在 AArch64 上則是一張由 16 個單一位元組組成的壓縮表，用 `ldrb w11, [x9, x8]` 讀取，用 `add x10, x10, x11, lsl #2` 乘以 4，並以第一個 case 區塊的 `adr` 為基底。辨識器從位元組表解碼出 `[0x24, 0x74, 0x54, ...]`，並回報 `compressed: true`。

### 同一個 switch 在四個層級

`digest` 裡有一個以 `sum / 10` 為條件的 switch，case 6 到 10，值為 1、2、4、8、8，之後把結果乘以 16。在 x86-64 上，它在 `-O0` 是跳躍表；在 `-O1` 是查找表，項目為 `[16, 32, 64, 128, 128]`；在 `-O2` 與 `-O3` 又變回跳躍表，四個 case 區塊分別儲存 `0x10`、`0x20`、`0x40`、`0x80`。從 `-O1` 起，乘以 16 這件事已經搬進了各個 case 裡。在 `-O0`，case 儲存的是 1、2、4 與 8，乘法留在 switch 之後。對 `-O1` 的查找表，辨識器把項目跟原始碼的值比較，找到一個固定比例，並回報 `foldedFactor: 16`。在 AArch64 上，`-O2` 的形式是一棵比較樹：樞紐在 8，對 6、7、8 做相等測試，再用一個範圍測試 `sub w9, w9, #9; cmp w9, #2; b.hs` 以兩條指令涵蓋 case 9 與 10。辨識器回報 `rangeTests: [[9, 10]]`。

有兩個旗標會移動這些分界。`-fno-jump-tables` 會讓 x86-64 上的 `table_switch`、`call_switch` 與 `digest` 的 switch 都變成比較樹，七個 case 的那個函式樞紐為 2 與 4。在 AArch64 上，`-mllvm -min-jump-table-entries=4` 仍讓 `call_switch` 保持為比較樹，所以在這個目標平台上，對一個五個 case 的間接呼叫 switch 來說，項目數並不是決定性的輸入。測試資料 `idioms-arm64-jt4-O2.o` 記錄了這次執行。

GCC 把兩種決策都放在 `tree-switch-conversion.cc`，類別有 `jump_table_cluster`、`bit_test_cluster`、`switch_decision_tree` 與 `switch_conversion`。它的 `-ftree-switch-conversion` 在 `-O2` 開啟，`-fjump-tables` 與 `-fbit-tests` 在 `-O1` 開啟，跳躍表的門檻來自 `case-values-threshold`，其預設值由機器決定。這台機器上沒有安裝 GCC，所以這些名稱來自 GCC 的原始碼與手冊，要核對它們，請用 Compiler Explorer。

## 迴圈：被向量化、被展開，或被取代

LLVM 的迴圈向量化器在 `-O2`、`-O3` 與 `-Os` 開啟，在 `-O0` 與 `-O1` 關閉，這條規則可以追溯到 2014 年 1 月的 LLVM 3.4。`-O2` 下的 `sum_n` 展示了這個形狀的每一個部分：

```text
     1f6: 83 fe 07                     	cmpl	$0x7, %esi
     1f9: 77 09                        	ja	0x204 <sum_n+0x14>
     206: 81 e2 f8 ff ff 7f            	andl	$0x7ffffff8, %edx
     230: f3 0f 6f 14 37               	movdqu	(%rdi,%rsi), %xmm2
     235: 66 0f fe c2                  	paddd	%xmm2, %xmm0
     239: f3 0f 6f 54 37 10            	movdqu	0x10(%rdi,%rsi), %xmm2
     23f: 66 0f fe ca                  	paddd	%xmm2, %xmm1
     243: 48 83 c6 20                  	addq	$0x20, %rsi
     24a: 75 e4                        	jne	0x230 <sum_n+0x40>
     24c: 66 0f fe c8                  	paddd	%xmm0, %xmm1
     250: 66 0f 70 c1 ee               	pshufd	$0xee, %xmm1, %xmm0
     262: 66 0f 7e c8                  	movd	%xmm1, %eax
     270: 03 04 97                     	addl	(%rdi,%rdx,4), %eax
     279: 75 f5                        	jne	0x270 <sum_n+0x80>
```

守衛 `cmpl $7; ja` 把迭代次數小於 8 的情況送到純量迴圈。遮罩 `andl $0x7ffffff8` 把迭代次數向下捨入到 8 的倍數。迴圈本體每次迭代載入 32 個位元組到兩個 `xmm` 累加器，每個各有四個 32 位元的 lane，所以向量化因子是 4，交錯因子是 2。迴圈結束後，`paddd`、兩條 `pshufd`、再兩條 `paddd` 以及 `movd`，把八個 lane 歸約成一個整數。位於 `0x270` 的迴圈是處理最後 0 到 7 個元素的純量餘數迴圈。辨識器從回邊（back edge）找到迴圈，看到 SIMD 暫存器，從 `paddd` 讀出 lane 數，數出不同的累加器數量，把步長 `0x20` 除以 4，然後回報 `4 lanes x 2 accumulators = 8 elements per iteration`，並把遮罩、守衛、歸約與餘數迴圈列為欄位。AArch64 用 `ldp q2, q3`、兩條 `add v.4s`、`addv s0, v0.4s` 與 `fmov w8, s0` 做同樣的事。

固定的迭代次數會讓迴圈消失。`sum4` 是一條 `movdqu`、歸約，以及 `movd`，沒有回邊。`poly8` 無法向量化，因為每次迭代都依賴前一次的累加器，所以編譯器把它展開八次：從 `%rdi` 起、偏移 0 到 `0x1c` 的八次載入，每次後面都跟著一個位移 5 與一個減法，用來計算 `acc * 31`。辨識器數出以同一個基底、連續偏移的載入，並回報 `loop unrolled by 8, no back edge`。在 AArch64 上，同樣的載入以四組 `ldp` 配對出現。

用 `-fno-vectorize -fno-slp-vectorize` 關掉向量化器，`sum_n` 就變成一個展開 8 次的純量迴圈，有八條 `addl k(%rdi,%rdx,4), %eax` 與 `addq $8`，外加一個餘數迴圈。`sum4` 變成四次加法。辨識器對前者回報 `unrolled loop`，帶 `copies: 8` 與 `indexStep: 8`；對後者回報 `copies: 4`。

第 33 課在 `-O2` 的 `total` 裡找到兩條回邊，並稱它們為兩個迴圈。這一課為它們命名：同一個原始碼迴圈的一個向量本體與一個純量餘數。只有當一條回邊的目標能再次到達它時，那條回邊才是迴圈。`is_loop()` 會檢查這一點，因為 AArch64 上的 `digest` 含有往回跳到共用預設區塊的分支，它們不是迴圈，而辨識器的第一版曾把它們算成向量迴圈。

### 變成函式庫呼叫的迴圈

從 `-O1` 起，`LoopIdiomRecognize` 會把一個把每個位元組都存成零的迴圈，變成對 `memset` 的呼叫。`-O2` 下的 `fill` 是 `testl %esi, %esi; jle; movl %esi, %edx; xorl %esi, %esi; jmp memset@PLT`。這個呼叫是一次尾跳躍，帶著重定位 `R_X86_64_PLT32 memset-0x4`，而函式的 `retq` 只出現在空路徑上。辨識器回報 `store loop recognized as memset(...)`，並拿原始碼的迴圈來驗證，因為原始碼從頭到尾沒提到 `memset`。

`copy16` 以常數 16 呼叫 `memcpy`，x86 後端在每次 `memcpy` 最多 8 次儲存的上限內，把它就地展開成 `movups (%rsi), %xmm0; movups %xmm0, (%rdi)`。在 `-O0` 下，同一個呼叫是兩組 8 位元組的 `movq` 配對。加上 `-fno-builtin` 後，呼叫就維持是呼叫，即帶 `movl $0x10, %edx` 的 `jmp memcpy@PLT`；`fill` 則保留它的迴圈，接著向量化器把它變成每次迭代做兩次 16 位元組 `movups` 儲存的迴圈。對那個建置，辨識器回報 `vectorized store loop: 2 x 16-byte stores = 32 bytes per iteration`。

## 消失或變成跳躍的呼叫

`tail_caller` 回傳 `tail_target(x + 1)`。在 `-O0` 下，它是 `addl $0x1, %edi; callq tail_target@PLT; addq $0x10, %rsp; popq %rbp; retq`。在 `-O2` 下，它是 `incl %edi; jmp tail_target@PLT`，除此之外什麼都沒有。呼叫者的堆疊框不見了，被呼叫的函式直接回到呼叫者的呼叫者。在 AArch64 上，這個跳躍是帶 `R_AARCH64_JUMP26` 的 `b tail_target`。辨識器把帶有呼叫重定位的 `jmp` 或 `b` 視為尾呼叫。第 33 課的遞迴下降必須把它當成函式的出口，因為目標位於函式之外。

`twice_sum` 呼叫 `leaf_add`。在 `-O0` 下，這個呼叫還在：`callq leaf_add@PLT`。從 `-O1` 起，`leaf_add` 的本體 `leal (%rdi,%rsi), %eax` 出現在 `twice_sum` 裡面，呼叫已經不存在。在 `-O0` 下，clang 把每個函式都標記為 `optnone` 與 `noinline`，只執行 always-inliner。辨識器從原始碼知道 `twice_sum` 會呼叫 `leaf_add`，找不到對它的呼叫或尾跳躍，接著就在呼叫者裡尋找被呼叫函式的本體形狀：比對助憶符與來源運算元、拿掉目的運算元，所以 AArch64 呼叫者裡的 `add w8, w1, w0` 會跟被呼叫函式裡的 `add w0, w1, w0` 相符。一次相符就是證據。

`dispatch` 兩者兼具：一張 16 個項目的跳躍表，每個 case 都是 `movl %esi, %edi; jmp fN@PLT`。辨識器回報一個 switch 與 16 個尾呼叫，全部都對照原始碼裡的 16 個呼叫驗證通過。

## 變成資料搬移的分支

`clamp_max` 是 `movl %esi, %eax; cmpl %esi, %edi; cmovgl %edi, %eax`。求值器把 `%edi` 命名為 `a`、`%esi` 命名為 `b`，記下這次比較，並把 `cmovg` 讀成 `a > b ? a : b`，正是原始碼的寫法。`abs_int` 是 `movl %edi, %eax; negl %eax; cmovsl %edi, %eax`，讀成 `-x < 0 ? x : -x`；AArch64 把它寫成 `cmp w0, #0; cneg w0, w0, mi`，讀成 `x < 0 ? -x : x`。`is_pos` 是 `xorl %eax, %eax; testl %edi, %edi; setg %al`，讀成 `(x > 0)`。用 GCC 的話說，這些是 `-fif-conversion`；用 LLVM 的話說，則是 `cmov` 選擇。LLVM 的 `X86CmovConversion` pass 在判斷有利時，可以把 `cmov` 轉回分支，這也是為什麼同一份原始碼在迴圈裡可能呈現任一種形狀。

在 `-O0` 下，這些都不存在。`clamp_max` 是一次比較、一條 `jle`、兩次存到同一個槽位，以及一次載入。辨識器在 `-O0` 時對它什麼都不回報，從 `-O1` 起則回報 `branchless select`，這是圖中呈現出來的事實之一。

`mul9` 是一條 `leal (%rdi,%rdi,8), %eax`，辨識器回報 `strength reduction` 與 `x * 9`，因為原始碼乘以 9。它只在原始碼裡確實有這個倍數時才這樣回報；一條拿來縮放表格索引的 `lea` 並不是乘法。

## 兩個看起來像慣用模式的強化功能

堆疊保護器是編譯器的一項功能，它留下的形狀，代理很容易誤讀成程式邏輯。把 `canary.c` 以 `-fstack-protector-strong` 為 x86-64 Linux 編譯，會得到：

```text
       7: 64 48 8b 04 25 28 00 00 00   	movq	%fs:0x28, %rax
      10: 48 89 44 24 40               	movq	%rax, 0x40(%rsp)
      26: 64 48 8b 0c 25 28 00 00 00   	movq	%fs:0x28, %rcx
      2f: 48 3b 4c 24 40               	cmpq	0x40(%rsp), %rcx
      34: 75 05                        	jne	0x3b <with_canary+0x3b>
      3b: e8 00 00 00 00               	callq	0x40 <plain_leaf>
		000000000000003c:  R_X86_64_PLT32	__stack_chk_fail-0x4
```

`%fs:0x28` 是 glibc 的 `tcbhead_t` 裡的 `stack_guard`，位於位元組偏移 40，而 LLVM 的 `getIRStackGuard` 為 glibc、bionic 與 Fuchsia 指定的正是這個槽位。序言把守衛值複製到緩衝區上方，結語做比較，失敗路徑呼叫 `__stack_chk_fail`。在 AArch64 Linux 上，守衛值來自全域變數 `__stack_chk_guard`，透過 GOT 以 `adrp` 與 `ldr` 取得，失敗時是 `bl __stack_chk_fail`。辨識器回報守衛值的來源、槽位、比較與失敗呼叫。沒有陣列的 `plain_leaf` 在 `strong` 下沒有 canary，因為 `strong` 保護的是有陣列、`alloca` 或有取位址區域變數的函式。研究筆記也記錄了 MSVC 在 `/GS` 下的形式：一個跟 `%rsp` 混合的 cookie，由 `__security_check_cookie` 檢查；這台機器上沒有 MSVC 連結器，所以這個形狀只根據編譯器的組合語言輸出描述。

`-fcf-protection=full` 會在每個函式的第一條指令放上 `endbr64`，位元組為 `f3 0f 1e fa`。在支援控制流程強制（control-flow enforcement）的處理器上，它是間接分支的著陸點（landing pad），在其他處理器上則當成 `nop` 執行。因為這個緣故，Ghidra 的 x86-64 函式起點樣式裡，包含了加上 `endbr64` 前綴的 `push rbp; mov rbp, rsp` 變體。辨識器把它回報為 `cet landing pad`，這樣以四個不尋常位元組開頭的函式就不會被誤當成資料。

## 反編譯器會折疊什麼

第 37 課的每一個反編譯器，都會把其中一些推導當成改寫規則來執行。Ghidra 的反編譯器在 `ruleaction.cc` 裡為它們命名。`RuleDivOpt` 是「Convert INT_MULT and shift forms into INT_DIV or INT_SDIV」，形式為 `sub( (zext(V)*c), d) >> e => V / (2^n/(c-1)) where n = d*8 + e`，以及使用 `sext` 與 `s>>` 的有號變體。`RuleModOpt` 是「Simplify expressions that optimize INT_REM and INT_SREM」。`RuleDivTermAdd` 處理加法修正，`RuleSignDiv2` 把 `(V + -1*(V s>> 31)) s>> 1` 變成 `V s/ 2`，`RulePositiveDiv` 則把對符號位元為零之值的有號除法變成無號除法。第 37 課擷取了 Ghidra 12.1.4 對第 33 課 `-O1` 下 `grade` 的輸出，內容是 `uVar2 = param_1 / 10 - 6;`。除法已經被折疊了。

這些規則的輸入不需要 Java 就看得到。虛擬環境裡的 pypcode 4.0.1 使用與 Ghidra 相同的 SLEIGH 規格做提升，而 `code/fixtures/idioms-x86_64-O2.lifts.json` 存放著 `div10s` 的原始 P-code：七條指令共 112 筆項目，其中 7 筆是開啟每條指令的 `IMARK` 標記，裡面包括 `unique[95a00:8] = sext(0x66666667)` 之後的 `RAX = RAX * unique[95a00:8]`、`RCX = RCX >> unique[d1a00:4]`，以及 `RAX = RAX s>> unique[c5c00:4]`。`shrq` 帶了 41 個運算，`sarq` 帶了 40 個，其中大部分都在計算旗標。`RuleDivOpt` 在這串資料流裡比對到乘法與兩次位移，死碼消除則把沒有人讀取的旗標移除。

angr 10.0.3 在我們的 `-O2` 目的檔上執行過，`idioms-x86_64-O2.angr.json` 存放它對 20 個函式的反編譯輸出。它會折疊無號形式：`div10u` 是 `return a0 / 10;`。它不會折疊有號形式：`div10s` 是 `v1 = a0 * 1717986919; return ((long long)(v1) >> 0x22) + (v1 >> 63);`，`mod10s` 是 `a0 - (...) * 2 * 5`。對 `div7u` 它印出 `(a0 / 7 + ((a0 * 6 / 7 & 0xffffffff) >> 1 & 0xffffffff) & 0xffffffff) >> 2`，修正項以算術的樣子留了下來。它把 `mul9` 折疊成 `a0 * 9`、把 `linear_switch` 折疊成 `(a0 < 7 ? a0 * 10 + 10 : 0xffffffff)`、把 `clamp_max` 折疊成 `((int)a1 < (int)a0 ? a0 : a1)`、把 `is_pos` 折疊成 `a0 > 0`，並把 `fill` 折疊成 `return memset(a0, 0, a1);`。它把 `table_switch` 印成一次載入 `*(int *)(4 * a0 + 4195400)`，沒有那些值；把 `sum_n` 印成帶 `_mm_add_epi32` 與 `_mm_shuffle_epi32` intrinsic 的樣子；把 `tail_caller` 印成 `tail_target(); return;`，參數不見了。在 `digest` 裡，跳躍表變成 `goto *((void *)(...))`，表格算術被完整寫了出來。

radare2 6.2.4 與 rizin 0.9.1 從原始碼建置進研究快取，並在同一個目的檔上執行過。radare2 的 `pdc` 把 `div10s` 印成 `rax = rax * 0x66666667; rcx >>>= 0x3f; rax >>= 0x22; eax += ecx`，是沒有任何折疊的暫存器層級虛擬 C；把 `table_switch` 印成 `eax = dword [rcx + rax*4]`，並在 `lea` 上附註 `RELOC 32 .rodata`。rizin 沒有內建的反編譯器；它的 `aoi` 把 `imul` 的 RzIL 印成一個 128 位元的乘積。lldb-1703.0.236.21 能載入這個 ELF 目的檔，它的 `disassemble -n div10s` 印出的七條指令跟 `llvm-objdump` 相同，因為兩者都使用 LLVM 的反組譯器。Capstone 5.0.7 解碼同樣的位元組，回報像 `ret` 與 `mode64` 這樣的群組；它是一個解碼器，而慣用模式從來不會出現在解碼器的輸出裡。IDA Pro 與 Binary Ninja 沒有在這裡執行。它們的文件描述了這類改寫發生的階段，也就是 microcode 最佳化與 MLIL 到 HLIL 的 pass，而這一課不對它們會折疊哪些慣用模式做任何主張。

Compiler Explorer 是正向方向的工具。貼上 `idioms.c`，選一個像「x86-64 clang 18.1.0」或「ARM64 GCC 14.2.0」這樣的編譯器項目，再設定旗標。這個服務列出約 1,050 個 C 編譯器項目，並提供 API：`GET /api/compilers/c` 回傳識別碼，`POST /api/compiler/<id>/compile` 以 JSON 回傳組合語言。Matt Godbolt 在 2019 年的 ACM Queue 文章中，用這個工具逐一走過除法、母體計數（population count）、串接條件判斷與加總的慣用模式。用它來取得這台機器產生不了的 GCC 輸出，並把 GCC 12 起的跳躍表門檻與 `-O2` 向量化預設，跟測試資料裡的 clang 輸出做比較。

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/39-compiler-idioms-and-optimization
python3 code/main.py
npx tsx code/main.ts
```

輸出是一份 JSON 報告。對 18 個建置中的每一個，它列出每個函式與其慣用模式，包括種類、原始碼形式、證據位址、驗證結果與 detail 欄位。最後是每個建置的種類矩陣、兩種架構的 `-O2` 對 `-O3` 比較，以及 `unverified` 清單。

預期的形狀：

```json
{
  "builds": {
    "idioms-x86_64-O2": {
      "arch": "x86_64", "level": "O2", "flags": "x86_64",
      "functions": {
        "div7u": [{"kind": "division", "source": "x / 7", "evidence": ["0x30", "0x32", "0x39", "0x3d", "0x3f", "0x41", "0x43"], "verified": true, "form": "magic multiply with add fix-up", "magic": "0x24924925", "effectiveMagic": "0x124924925", "shift": 35, "...": "..."}],
        "table_switch": [{"kind": "switch", "source": "switch (k) as lookup table", "table": ".rodata+0x28", "entries": 7, "values": [10, 20, 30, 40, 50, 60, 71], "...": "..."}],
        "sum_n": [{"kind": "vector loop", "lanes": 4, "accumulators": 2, "elementsPerIteration": 8, "...": "..."}]
      }
    }
  },
  "kindMatrix": {"idioms-x86_64-O2": {"division": 5, "modulo": 3, "switch": 6, "vector loop": 3, "...": "..."}},
  "sameCodeAtO2AndO3": {"x86_64": {"identical": true}, "arm64": {"identical": false, "differences": ["..."]}},
  "unverified": []
}
```

依照這個順序閱讀 `code/main.py`：

1. `parse_listing()` 把 `llvm-objdump -d -r` 的文字轉成函式、指令與附帶的重定位，兩種架構都支援。
2. `ElfFile` 讀取區段、符號與 `.rela.*` 項目，`words()` 讀取表格項目。
3. `magic_numbers()`、`divisor_from_magic()` 與 `evaluate_division()` 是 Granlund-Montgomery 推導的正向、反向，以及指令序列形式。
4. `parse_source()` 從 C 檔案擷取驗證所需的結構。
5. `Evaluator` 是逐區塊的符號處理，負責為暫存器與堆疊槽位命名。
6. `find_divisions()` 與 `find_modulos()` 比對乘法、位移、修正、乘回與 2 的冪次這幾種形式。
7. `find_switches()` 把 switch 分類為跳躍表、查找表、線性映射、選擇鏈、比較樹與比較鏈。
8. `find_vector_loops()`、`find_unrolled_loops()`、`find_tail_calls()`、`find_inlined_calls()`、`find_selects()`、`find_memory_builtins()`、`find_stack_protector()`、`find_cet()` 與 `find_strength_reduction()` 負責其餘部分。
9. `analyze_function()` 依序執行它們，把每個慣用模式的結果名稱餵給下一輪求值器。

另外還有三個指令。`python3 code/main.py scan FILE.objdump.txt [FUNCTION]` 對單一清單執行辨識器，目的檔與對應的 C 檔會在它旁邊找到。`python3 code/main.py magic DIVISOR [signed]` 印出乘數、位移量、誤差，以及這個恆等式在邊界值上是否成立。`python3 code/main.py figure-data` 印出圖所內嵌的資料。

## 框架應用

對一個你自己建置的新目的檔，依照這個順序使用辨識器。

1. 從目的檔擷取 `llvm-objdump -d -r`，並把確切的編譯指令放在旁邊。辨識器從清單的標頭讀出架構。
2. 對清單執行 `scan`，先讀 `unverified` 項目。每一筆要不是原始碼解析器沒看到的結構，就是辨識器誤讀的形狀，兩者都值得去看一下證據位址。
3. 對每個除法，讀 `algorithm` 欄位。當 `clangMatchesAlgorithm` 為 true，代表編譯器選了最小的有效位移量。當它為 false，代表編譯器有一個你還不知道的理由；把常數記下來。
4. 對每個 switch，比較你建置的各層級的 `lowering`。表格變成樹，或樹變成表格，都標示出一個你可以從 LLVM 原始碼叫出名字的門檻。
5. 對每個迴圈，讀 `elementsPerIteration` 與 `scalarRemainderLoop`，然後確認第 33 課回報的兩條回邊屬於同一個原始碼迴圈。
6. 在同一個目的檔上執行一個反編譯器，把它的文字引用在每個慣用模式旁邊，並記錄它折疊了哪些。這份紀錄是第 45 課的基準。

## 互動實驗

### 實驗 A：推導魔術數字，再把它找出來

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/39-compiler-idioms-and-optimization/code
python3 -q
```

執行：

```python
from main import *
magic_numbers(10), magic_numbers(10, signed=True)
magic_numbers(7), magic_numbers(7, signed=True)
divisor_from_magic(0x66666667, 34, signed=True), divisor_from_magic(0x66666667, 33, signed=True)
```

在第一次呼叫之前，先在紙上算出 `ceil(2^35 / 10)`。接著在一份 `idioms.c` 的副本裡加上函式 `unsigned div13(unsigned x) { return x / 13; }`，用 `build_fixtures.sh` 裡的指令以 `-O2` 建置，再拿清單裡的常數跟 `magic_numbers(13)` 核對。

### 實驗 B：表格與樹

```python
listing = load_listing("idioms-x86_64-O2.objdump.txt")
elf = load_elf("idioms-x86_64-O2.o")
sources = load_source("idioms.c")
[i.to_dict() for i in analyze_function(listing, "table_switch", elf, sources)]
[i.to_dict() for i in analyze_function(listing, "sparse_switch", elf, sources)]
elf.words(".rodata", 0x28, 7)
```

在一份 `table_switch` 的副本裡把 `71` 改回 `70`，以 `-O2` 重新建置，看查找表變成線性映射。接著把其中一個 case 值改成 1000，看它維持為 `ArrayKind` 表格。

### 實驗 C：三種設定下的迴圈

```python
for name in ("idioms-x86_64-O1", "idioms-x86_64-O2", "idioms-x86_64-novec-O2"):
    print(name, [i.source for i in analyze_function(load_listing(name + ".objdump.txt"), "sum_n", load_elf(name + ".o"), sources)])
```

手繪 `-O2` 下 `sum_n` 的控制流程圖，標出守衛、遮罩、向量本體、歸約與餘數迴圈，再跟 `detail` 欄位比較。

### 實驗 D：共用的商

```python
for name in ("idioms-x86_64-O1", "idioms-arm64-O1"):
    print([(i.kind, i.source, i.detail.get("sharedQuotient")) for i in analyze_function(load_listing(name + ".objdump.txt"), "digest", load_elf(name + ".o"), sources)])
```

閱讀 `digest` 的 `-O1` 清單，找出 x86-64 上把商與其符號修正合併起來的兩條指令。然後解釋為什麼 AArch64 的建置只需要一條。

## 練習實驗

在測試資料裡加入位元技巧，並擴充辨識器。

要求：

- 用 GCC 內建函式與移位加 OR 的旋轉寫出 `popcount`、`ctz` 與 `rotl` 函式，分別在有與沒有 `-mpopcnt -mbmi` 的情況下以 `-O2` 建置，並把目的檔連同其清單一起提交。
- 辨認 `TargetLowering::expandCTPOP` 產生的 `0x55555555`、`0x33333333`、`0x0f0f0f0f`、`0x01010101` 母體計數序列，並以這四個常數為證據回報為 `popcount`。
- 把 `rep bsfl` 辨認為 `tzcnt` 或 `bsf` 的編碼，把 `roll %cl` 辨認為旋轉，並把兩者都解碼回內建函式。
- 把新的種類加入 `parse_source()` 的驗證，使得只有在原始碼呼叫 `__builtin_popcount` 時，`popcount` 慣用模式才算驗證通過。
- 為每個慣用模式加一個測試，從測試資料的清單讀出常數。

成功的標準是：`python3 code/main.py` 在兩個建置中都以 `verified: true` 回報這三個新種類，而且測試套件回報的 `unverified` 清單仍然是空的。

## 課程產物

這一課附有 `outputs/skill-compiler-idioms-and-optimization.md`。用它把一份清單、一個目的檔與它的原始碼，轉成一份附有反編譯器比較、經過驗證的慣用模式報告。它要求每一項主張都附證據位址、每個除法都附魔術數字推導、每個 switch 都附降低種類與項目來源，並且每個慣用模式都附一行引用的反編譯器輸出。

## 驗證成果

執行示範與確定性的測試套件：

```bash
cd phases/13-tools-and-protocols/39-compiler-idioms-and-optimization
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

驗證應該證明：

- 清單解析器從 `-O2` 目的檔讀出 25 個函式、保留位元組，並把 `R_X86_64_PC32 .rodata+0x24` 附加到 `table_switch` 裡的 `leaq`
- ELF 讀取器從 `.rodata+0x28` 回傳 `[10, 20, 30, 40, 50, 60, 71]`，並在 `.rela.rodata` 裡回傳十筆重定位
- `magic_numbers` 回傳 `0xcccccccd` 配位移 35、`0x66666667` 配 34、`0x124924925` 配 35 與加法形式、`0x55555556` 配 32，以及 `0xaaaaaaab` 配 33
- 對 2 到 64 之間每個不是 2 的冪次的除數，無論有號或無號，這個恆等式在 32 位元的邊界值上都成立
- `divisor_from_magic` 從各自的配對還原出 10、5、7 與 3，並拒絕錯誤的配對
- 加法修正序列精確地計算出 `n // 7`
- 四個 x86-64 除法回報正確的乘數、位移量、除數與形式，四個 AArch64 除法則能解碼 `mov` 與 `movk`
- `-O0` 使用 `divl` 與 `idivl`，`-O0 -fast-isel=false` 使用乘法，而 `-O0` 下的 `digest` 混用兩者
- 取餘數被辨認為乘回、`msub`、2 的冪次、`sdiv` 加 `mul` 加 `subs`，以及硬體 `idivl`
- 共用的商在 `-O1` 下同時保留除法與取餘數
- 五種降低方式在兩種架構的 `-O2` 下都被分類，並附上公式、值、目標、樞紐與選擇運算式
- `-O0` 的 switch 在 x86-64 上是跳躍表，在 AArch64 上是比較鏈
- `digest` 的 switch 在 x86-64 上依序是跳躍表、折疊倍數為 16 的查找表、有四個不同目標的跳躍表，在 AArch64 上則是帶 9 到 10 範圍測試的比較樹
- `-fno-jump-tables` 產生比較樹，而 16 個 case 的 `dispatch` 在 x86-64 上從重定位讀出目標，在 AArch64 上從壓縮的位元組表讀出目標
- 向量迴圈回報 4 個 lane、2 個累加器、每次迭代 8 個元素、遮罩、守衛、歸約與餘數迴圈
- 固定迭代次數的迴圈被完全向量化或完全展開，而 `-fno-vectorize` 展開 8 次
- `-O1` 沒有向量化，`-O2` 與 `-O3` 在 x86-64 上完全相同，在 AArch64 上只在 `call_switch` 有差異：`-O3` 有 17 條指令，`-O2` 有 18 條
- `-fno-builtin` 把儲存迴圈變成向量化的儲存迴圈，並讓 `memcpy` 維持為呼叫
- 尾呼叫、`memset` 取代、就地展開的 16 位元組複製，以及 `-O0` 的兩次搬移複製都被辨認出來
- 從 `-O1` 起，被內嵌的被呼叫函式能依其本體形狀找到
- 選擇會解碼為 `a > b ? a : b`、`-x < 0 ? x : -x`、`(x > 0)` 與 `sum % 10 < 5 ? sum % 10 : 5`
- 堆疊保護器回報 `%fs:0x28`、槽位與 `__stack_chk_fail`，而 CET 建置的每個函式都回報 `endbr64`
- 原始碼解析器讀出函式指標參數、switch 的 case、呼叫與累加器名稱
- 每個建置中的每個慣用模式都驗證通過，種類矩陣也相符
- 互動圖內嵌的資料，與分析產生的資料相同

## 生產環境的失敗模式

| 失敗 | 薄弱的工具回報什麼 | 分析必須證明什麼 |
|---|---|---|
| 乘以一個大的奇數常數 | 「乘以 1717986919」 | 這個常數是某個 `d` 的 `ceil(2^s / d)`，誤差滿足界限，且位移量是最小的有效值 |
| 32 位元位移之後的加法修正 | 五條算術指令 | 乘數有 33 位元寬，而尾巴是同一方法的加法形式 |
| 同一個乘數、不同的位移量 | 同一個除數 | 位移量決定除數：34 是 10，33 是 5 |
| 2 的冪次有號取餘數 | 「加 7、遮罩、相減」 | 偏差讓結果朝零捨入，而結果是 `x % 8` |
| 從 `.rodata` 做索引載入 | 「一張跳躍表」 | 一張值的查找表，項目從加數加 4 處的位元組讀出 |
| 仿射算術加一條 `cmov` | 「計算 10k + 10」 | 一個被降低為線性映射的 switch，並對照每一個原始碼 case 驗證過 |
| 帶有序分割的比較鏈 | 「一串 if」 | 在 case 常數上的二分搜尋，並叫出各個樞紐 |
| 往回跳到預設區塊的分支 | 「一個迴圈」 | 目標以無條件跳躍離開該區域；它是一段共用的尾端 |
| 一個函式裡有兩條回邊 | 「兩個迴圈」 | 一個原始碼迴圈：向量本體與它的純量餘數 |
| 沒有 `ret` 的 `jmp memset@PLT` | 「函式沒有回傳」 | 一個透過被呼叫函式回傳的尾呼叫，取代了儲存迴圈 |
| 被呼叫函式不在呼叫圖裡 | 「從未被呼叫」 | 被內嵌了：被呼叫函式的本體形狀出現在呼叫者裡 |
| `%fs:0x28` 的載入與比較 | 「讀取執行緒區域資料」 | 堆疊保護器的 canary，失敗路徑通往 `__stack_chk_fail` |
| 函式開頭有四個奇怪的位元組 | 「函式之前的資料」 | `endbr64`，也就是 CET 的著陸點 |
| 反編譯器顯示原始算術 | 「工具錯了」 | 工具沒有套用折疊；推導給出原始碼形式，而引用的輸出記錄了這個落差 |

## 維運準則

比對形狀，把推導反過來跑，寫下能證明它的常數。回報每個慣用模式時附上證據位址與解碼後的原始碼形式，拿你編譯的原始碼逐一驗證，並引用每個反編譯器對同一批位元組印出的內容。

## 延伸閱讀

- [Granlund, Montgomery, "Division by Invariant Integers using Multiplication" (PLDI 1994)](https://gmplib.org/~tege/divcnst-pldi94.pdf)
- [Warren, Hacker's Delight, 2nd edition, Chapter 10: Integer Division By Constants](https://www.informit.com/store/hackers-delight-9780321842688)
- [Lemire, Kaser, Kurz, "Faster Remainder by Direct Computation" (2019)](https://arxiv.org/abs/1902.01961)
- [libdivide，以執行期常數做除法的純標頭檔函式庫](https://github.com/ridiculousfish/libdivide)
- [LLVM `DivisionByConstantInfo.cpp`](https://github.com/llvm/llvm-project/blob/main/llvm/lib/Support/DivisionByConstantInfo.cpp)
- [LLVM `SwitchLoweringUtils.cpp`](https://github.com/llvm/llvm-project/blob/main/llvm/lib/CodeGen/SwitchLoweringUtils.cpp) 與 [`TargetLoweringBase.cpp`](https://github.com/llvm/llvm-project/blob/main/llvm/lib/CodeGen/TargetLoweringBase.cpp)
- [LLVM `SimplifyCFG.cpp`，`simplifySwitchLookup`](https://github.com/llvm/llvm-project/blob/main/llvm/lib/Transforms/Utils/SimplifyCFG.cpp)
- [LLVM 自動向量化文件](https://llvm.org/docs/Vectorizers.html) 與 [LLVM 3.4 版本說明](https://releases.llvm.org/3.4/docs/ReleaseNotes.html)
- [LLVM `LoopIdiomRecognize.cpp`](https://github.com/llvm/llvm-project/blob/main/llvm/lib/Transforms/Scalar/LoopIdiomRecognize.cpp)
- [LLVM `X86CmovConversion.cpp`](https://github.com/llvm/llvm-project/blob/release/20.x/llvm/lib/Target/X86/X86CmovConversion.cpp)
- [LLVM `StackProtector.cpp`](https://github.com/llvm/llvm-project/blob/main/llvm/lib/CodeGen/StackProtector.cpp) 與 [`X86ISelLoweringCall.cpp`，`getIRStackGuard`](https://github.com/llvm/llvm-project/blob/main/llvm/lib/Target/X86/X86ISelLoweringCall.cpp)
- [glibc `sysdeps/x86_64/nptl/tls.h`，`tcbhead_t`](https://sourceware.org/git/?p=glibc.git;a=blob;f=sysdeps/x86_64/nptl/tls.h)
- [GCC `tree-switch-conversion.cc`](https://github.com/gcc-mirror/gcc/blob/master/gcc/tree-switch-conversion.cc)、[GCC 最佳化選項](https://gcc.gnu.org/onlinedocs/gcc/Optimize-Options.html) 與 [GCC 12 版本說明](https://gcc.gnu.org/gcc-12/changes.html)
- [Ghidra 反編譯器 `ruleaction.cc`](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Features/Decompiler/src/decompile/cpp/ruleaction.cc)
- [angr 反編譯器文件](https://docs.angr.io/en/latest/analyses/decompiler.html)
- [radare2 手冊：反編譯器](https://book.rada.re/arch/decompile.html)
- [Compiler Explorer API](https://github.com/compiler-explorer/compiler-explorer/blob/main/docs/API.md)
- [Godbolt, "Optimizations in C++ Compilers: A practical journey", ACM Queue 17(5), 2019](https://queue.acm.org/detail.cfm?id=3372264)
- [Microsoft, `/GS` (Buffer Security Check)](https://learn.microsoft.com/en-us/cpp/build/reference/gs-buffer-security-check)
