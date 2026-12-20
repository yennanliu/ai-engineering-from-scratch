# 還原資料與型別：結構、陣列、C++ 物件與 DWARF

> 反編譯器手上有型別表時會印出 `a->balance`，沒有時則印出 `*(int *)(param_1 + 4)`。這一課從存取動作建出那張表，從 DWARF 5 讀出真正的那張表，並指出兩者在哪裡一致。

**類型：** 實作
**程式語言：** Python, TypeScript, C, C++, x86-64 assembly
**先修單元：** 階段 13 · 33（反組譯與控制流程）、階段 13 · 34（提升為虛擬碼）
**時間：** 約 140 分鐘

## 學習目標

- 依照 Intel SDM 的定址規則，把結構成員存取讀成基底暫存器加位移量，把陣列存取讀成基底加索引乘以步幅。
- 手動對 `struct account` 套用 System V 對齊規則，並解釋每一個填充位元組。
- 建一個型別還原的處理階段，把列表中的存取動作轉成欄位偏移量、寬度、種類、步幅與大小，每一項都附上證據。
- 為可重定位目標檔的 `.debug_info`、`.debug_abbrev`、`.debug_str_offsets` 與 `.debug_addr` 寫一個 DWARF 5 讀取器，並用 `llvm-dwarfdump` 對照檢查。
- 比較還原出的佈局與 DWARF 佈局，並把每一處差異歸類為缺少證據、合併的存取，或無法證明的種類。
- 從重定位讀出 Itanium C++ 的 vtable、它的 typeinfo 與它的修飾名稱，並把一次虛擬呼叫解析到某個槽位。

## 問題所在

你在沒有 `-g` 的情況下編譯了 `account.c`，然後問代理 `bump` 在做什麼。代理把目標檔送進 Ghidra 12.1.4，拿回了這個：

```c
void bump(long param_1,int param_2)
{
  *(int *)(param_1 + 4) = param_2 + *(int *)(param_1 + 4);
  return;
}
```

同一份原始碼加上 `-g` 編譯後，同一個反編譯器給出的是這個：

```c
int bump(account *a,int by)
{
  a->balance = by + a->balance;
  return a->balance;
}
```

兩個目標檔裡的指令一模一樣。差別在於一張型別表。有了這張表，反編譯器就知道第一個參數指向一個 32 位元組的結構，其中偏移量 4 的欄位是一個名叫 `balance`、4 位元組的 `int`。沒有這張表，反編譯器只知道有個 8 位元組寬的東西進了 `%rdi`，而且 `+4` 處的 4 個位元組被讀取又被寫入。

那張表裡的每一樣東西都有來源。偏移量 4 來自 `addl 0x4(%rax), %ecx` 的位移位元組。寬度 4 來自 `l` 後綴。名稱來自 `.debug_info` 裡的一筆 `DW_TAG_member` 項目。這一課兩半都會建：一個還原指令所能證明之事的處理階段，以及一個解碼編譯器所記錄之事的讀取器。兩者之間的落差，就是一個型別名稱的代價。

```figure
re-41-struct-recovery
```

## 成員存取就是一個位移量

Intel SDM 第 1 卷第 3.7.5 節把有效位址定義為 `Offset = Base + (Index * Scale) + Displacement`，其中比例因子為 1、2、4 或 8，位移量為 8、16 或 32 位元。第 3.7.5.1 節補上 64 位元模式的形式 `RIP + Displacement`。結構成員存取用的是第一種形式且不帶索引：基底暫存器存放物件的位址，位移量就是成員偏移量。陣列存取則加上索引項，元素大小由比例因子或另外一道乘法承載。

以 `-O0` 下的 `bump` 為例。`llvm-objdump -d -r` 產生的列表是：

```text
       4: 48 89 7d f8                  	movq	%rdi, -0x8(%rbp)
       e: 48 8b 45 f8                  	movq	-0x8(%rbp), %rax
      12: 03 48 04                     	addl	0x4(%rax), %ecx
      15: 89 48 04                     	movl	%ecx, 0x4(%rax)
```

用第 33 課的規則解碼 `03 48 04`。`03` 是 `ADD r32, r/m32`。ModRM `48` 是 `01 001 000`：`mod = 01` 表示帶 8 位元位移量的記憶體運算元，`reg = 001` 是 `%ecx`，`r/m = 000` 是 `%rax`。位移位元組是 `04`。這道指令讀取 `%rax + 4` 處的 4 個位元組，加進 `%ecx`。`llvm-objdump` 印出的 `l` 後綴是運算元大小，所以這個欄位寬 4 位元組。`%rax` 來自 `-0x8(%rbp)` 的堆疊框槽位，而那個槽位收到的是 `%rdi`，也就是 System V 呼叫慣例下的第一個整數引數。由此得出三個事實：第一個參數是指標，它所指向的物件在偏移量 4 有一個 4 位元組的欄位，而 `bump` 會讀寫這個欄位。

這些位元組裡沒有任何東西說出 `int`、`balance` 或 `struct account`。也沒有任何東西說出這個物件有多大。結構剩下的 28 個位元組，`bump` 完全看不到。

## System V 佈局規則

x86-64 psABI 第 3.1.2 節為聚合型別訂了三條規則：「Structures and unions assume the alignment of their most strictly aligned component. Each member is assigned to the lowest available offset with the appropriate alignment. The size of any object is always a multiple of the object's alignment.」（結構與聯集採用其中對齊要求最嚴格之成員的對齊；每個成員被放在符合其對齊要求的最低可用偏移量；任何物件的大小一律是該物件對齊的倍數。）同一份文件的圖 3.1 列出純量的大小與對齊：`char` 為 1 與 1，`short` 為 2 與 2，`int` 為 4 與 4，`double` 為 8 與 8，任何指標為 8 與 8。

把這些規則套用到 `account.c` 裡的結構：

```c
struct account {
    char kind;
    int balance;
    short code;
    double rate;
    const char *label;
};
```

| 成員 | 大小 | 對齊 | 放得下的最低偏移量 | 前方填充 |
|---|---|---|---|---|
| `kind` | 1 | 1 | 0 | 0 |
| `balance` | 4 | 4 | 4 | 3（位元組 1 到 3） |
| `code` | 2 | 2 | 8 | 0 |
| `rate` | 8 | 8 | 16 | 6（位元組 10 到 15） |
| `label` | 8 | 8 | 24 | 0 |

最後一個成員結束於 32。最嚴格的對齊是 8，而 32 是 8 的倍數，所以大小是 32，沒有尾端填充。32 個位元組中有 9 個是填充，而 psABI 說「The contents of any padding is undefined」（任何填充的內容皆未定義）。

成員的順序決定了大小。同樣五個成員若排成 `double, pointer, int, short, char`，會填在偏移量 0、8、16、20、22，結束於 23，再向上取整成 24。`code/main.py` 裡的 `sysv_layout()` 套用這三條規則，兩種結果都算得出來。Python 的 `ctypes` 模組透過宿主編譯器的慣例套用同樣的規則，對同一個結構，`ctypes.sizeof`、`ctypes.alignment` 以及每個欄位的 `.offset` 給出 32、8 與 `0, 4, 8, 16, 24`。當你在這台機器上建置並執行程式時，程式本身會印出第三份副本：

```text
sizeof 32 align 8
kind 0 balance 4 code 8 rate 16 label 24
sum 315 tag -3 projected 318.75 label_length 7
```

那個原生建置是 arm64。Arm AAPCS64 在第 5.10.1 節陳述了同樣的聚合規則，而 Apple 的 arm64 文件保留了這五種純量的大小，所以兩個目標平台上的數字一致。這一課的 x86-64 目標檔用 `-target x86_64-unknown-linux-gnu` 編譯，好讓第 33 課的 ELF 讀取器與下面的 DWARF 讀取器可以處理它們。

## 手動讀出結構的其餘部分

`bump` 只看得到一個欄位。`account.c` 裡另外四個函式看得到其餘的部分，而且每一個都展示了一種不同的指令形式。以下所有位址都出自 `account-x86_64-O0-g.objdump.txt`。

`sum_balances` 對一個結構陣列做索引：

```text
      51: 48 8b 45 f8                  	movq	-0x8(%rbp), %rax
      55: 48 63 4d ec                  	movslq	-0x14(%rbp), %rcx
      59: 48 c1 e1 05                  	shlq	$0x5, %rcx
      5d: 48 01 c8                     	addq	%rcx, %rax
      60: 8b 40 04                     	movl	0x4(%rax), %eax
```

`%rax` 是 `list`，`%rcx` 是符號延伸到 64 位元的 `i`，`shlq $0x5` 把它乘以 32。`addq` 之後，`%rax` 等於 `list + 32 * i`，而那次載入讀取的是第 `i` 個元素偏移量 4 處的 4 個位元組。在這個目標檔裡，這個位移次數是結構大小唯一以數字形式出現的地方。包含這些指令的迴圈從 `0x49` 延伸到 `0x72` 處的 `jmp 0x49`。

`tag` 讀取兩個窄欄位：

```text
      8c: 0f be 00                     	movsbl	(%rax), %eax
      98: 0f bf 48 08                  	movswl	0x8(%rax), %ecx
```

`movsbl` 載入偏移量 0 處的一個位元組並做符號延伸，所以偏移量 0 的欄位是有號的 1 位元組整數。`movswl` 以符號延伸載入偏移量 8 處的兩個位元組，所以偏移量 8 的欄位是有號的 2 位元組整數。在 `-O1` 下，第一個存取變成 `cmpb $0x6c, (%rdi)`，它仍然說明偏移量 0 處有 1 個位元組，但對正負號隻字未提。

`projected` 讀取一個浮點數：

```text
      cc: f2 0f 2a 40 04               	cvtsi2sdl	0x4(%rax), %xmm0
      d5: f2 0f 59 40 10               	mulsd	0x10(%rax), %xmm0
```

`cvtsi2sdl` 把記憶體中的有號 32 位元整數轉成 double，這證實了偏移量 4 存放的是有號 4 位元組整數。`mulsd` 乘上記憶體中的一個 double，所以偏移量 16 存放的是 8 位元組的浮點值。

`label_length` 讀取一個指標，然後跟著它走：

```text
      f3: 48 8b 40 18                  	movq	0x18(%rax), %rax
      f7: 48 63 4d f4                  	movslq	-0xc(%rbp), %rcx
      fb: 80 3c 08 00                  	cmpb	$0x0, (%rax,%rcx)
```

`movq` 讀取偏移量 24 處的 8 個位元組。單看這一點，它可能是 8 位元組整數，也可能是指標。`cmpb` 把載入的值當成記憶體運算元的基底。被當成位址使用的值就是指標。`cmpb` 從它讀取索引 `%rcx` 處的 1 個位元組，而在 `-O1` 下，迴圈內用 `leaq 0x1(%rcx), %rcx` 推進這個指標，所以被指向的元素彼此相隔 1 個位元組。

把這五個函式合起來，結構就是 `{ i8 at 0, i32 at 4, i16 at 8, f64 at 16, pointer at 24 }`，步幅為 32。位元組 1 到 3 與 10 到 15 的空隙，恰好就是 psABI 規則所預測的填充。指令沒有說出的是：成員名稱、這個指標是 `const char *`、偏移量 0 那個有號位元組的宣告型別（原始碼寫成 `char`），以及這五個函式收到的是同一個型別。最後這項主張來自 `main`，它把同一個堆疊框物件傳給全部五個函式。在 `-O0` 下，呼叫點讓這件事看得見：`callq bump` 之前是 `leaq -0x70(%rbp), %rdi` 接著 `addq $0x20, %rdi`，`callq tag` 之前則是 `addq $0x40, %rdi`。偏移量 0、`0x20` 與 `0x40` 是同一個陣列的三個元素，而填滿它的 `memcpy` 複製了 `0x60` 位元組，也就是 96 位元組，正好是三個 32 位元組的元素。

## 處理階段

`code/main.py` 裡的 `trace_function()` 依位址順序走過一個函式的指令，並維護一個小小的抽象狀態。持有者（holder）是一個 64 位元暫存器，或是像 `-0x8(%rbp)` 這樣的堆疊框槽位。每個持有者有三種值之一。`Pointer` 是一個根加上一個常數偏移量再加上一組步幅，其中一個步幅記錄的是「加上了該位元組數的某個未知倍數」。`Index` 是一個值未知、但為某個比例因子之倍數的整數。其他一切都是「無」。

狀態一開始，六個 System V 引數暫存器分別持有 `Pointer("param0", 0)` 到 `Pointer("param5", 0)`。接著每道指令套用一條規則：

- 在 64 位元暫存器與堆疊框槽位之間的 `movq` 會複製值。對暫存器做 32 位元或更窄的寫入，會讓它變成比例因子為 1 的 `Index`。
- 基底是指標的 `leaq` 會產生一個加上位移量的指標；若帶有索引暫存器，則把 `scale * index_scale` 加進步幅。基底是 `%rbp` 或 `%rsp` 的 `leaq` 指名一個堆疊框物件，`main` 就是這樣傳遞 `rows` 的。
- 對 `Index` 做 `shlq $n` 會把它的比例因子乘以 `2^n`，`imulq $k` 則乘以 `k`。
- 指標與索引的 `addq` 保留指標，並把索引的比例因子加進步幅。對指標做 `addq $k` 會移動它的偏移量，同時也記錄為該暫存器的一次遞增。
- 呼叫會讓每個由呼叫者保存的暫存器變成未知，並把持有指標的引數暫存器記錄為一個呼叫點。
- 任何基底暫存器持有指標的記憶體運算元，都會變成一筆 `Access`，帶著該指標的根與偏移量、由助憶符得出的寬度與種類，以及一個儲存旗標。

寬度與種類只由助憶符決定。`access_width()` 把 `b`、`w`、`l` 與 `q` 後綴對應到 1、2、4 與 8 位元組，把 `movsbl` 與 `movswl` 對應到有號窄載入，`movzbl` 對應到無號，`sd` 與 `ss` 純量 SSE 指令對應到 8 位元組與 4 位元組浮點數，`cvtsi2sdl` 對應到有號 4 位元組整數來源，16 位元組的 `movaps` 家族則對應到向量。`leaq` 與各種 `nop` 形式不算存取。

```python
if memory.base in FRAME_REGISTERS:
    return Pointer(f"frame({memory.base}{format_signed(memory.displacement) if memory.displacement else ''})", 0)
base = env.get(memory.base)
if not isinstance(base, Pointer):
    return Unknown
strides = set(base.strides)
if memory.index is not None:
    index_value = env.get(memory.index)
    strides.add((index_value.scale if isinstance(index_value, Index) else 1) * memory.scale)
return Pointer(base.root, base.offset + memory.displacement, frozenset(strides), base.origin)
```

透過指標載入 8 個位元組，會產生一個新指標，它的根指名它來自哪個欄位，例如 `param0->0x18`。之後當這個值被當成基底使用，或被 `leaq` 推進時，它所來自的那個欄位就被標記為已證明的指標。正是這條規則，讓偏移量 24 從「8 個位元組」變成「指標」。

### 四種步幅證據

`infer_layout()` 合併每個見證函式的存取，並從四種來源收集步幅，每一種都附上產生它的那道指令。

| 種類 | 來源 | 展示它的建置 |
|---|---|---|
| `scale` | 一個比例因子大於 1 的 `Index` 抵達了指標，來自 `shlq $0x5` 或 `imulq` | `-O0`，`0x59` 處的 `shlq $0x5, %rcx` |
| `loop-step` | 在同時包含該存取的迴圈內，對基底或索引暫存器做的 64 位元遞增 | `-O1`，`0x24` 處的 `addq $0x20, %rdx` |
| `offset-delta` | 在同一個迴圈內透過同一個基底暫存器、相隔固定距離的同寬度存取 | `-O2`，八次相隔 32 的載入 |
| `call-site` | 同一個堆疊框物件被傳給各見證函式時的偏移量 | `-O0`，`main` 傳入 `rows`、`rows+0x20`、`rows+0x40` |

迴圈就是一道向後的 `jmp` 或條件分支，而只有當迴圈範圍同時包含遞增與存取時，那次遞增才算數。這條規則排除了 `-O0` 下推進 `i` 的 `addl $0x1, %eax`，因為它是 32 位元加法，而且存取並不經過 `%eax`。最終步幅是找到的所有值的最大公因數。當步幅至少與最後一個欄位的結尾一樣大時，大小就是步幅。

### -O2 下的向量化迴圈

在 `-O2` 下，clang 會把 `sum_balances` 向量化。從 `0x50` 到 `0xaa` 的迴圈本體每一輪讀取八個元素：

```text
      3b: 48 8d 87 e4 00 00 00         	leaq	0xe4(%rdi), %rax
      50: 66 0f 6e 50 80               	movd	-0x80(%rax), %xmm2
      55: 66 0f 6e 98 60 ff ff ff      	movd	-0xa0(%rax), %xmm3
      61: 66 0f 6e 90 40 ff ff ff      	movd	-0xc0(%rax), %xmm2
      69: 66 0f 6e a0 20 ff ff ff      	movd	-0xe0(%rax), %xmm4
      7d: 66 0f 6e 10                  	movd	(%rax), %xmm2
      81: 66 0f 6e 58 e0               	movd	-0x20(%rax), %xmm3
      8a: 66 0f 6e 50 c0               	movd	-0x40(%rax), %xmm2
      8f: 66 0f 6e 60 a0               	movd	-0x60(%rax), %xmm4
      a0: 48 05 00 01 00 00            	addq	$0x100, %rax
      aa: 75 a4                        	jne	0x50 <sum_balances+0x40>
```

`%rax` 從 `list + 0xe4` 開始。這八個位移量把載入放在距離 `list` 偏移量 `0x04, 0x24, 0x44, 0x64, 0x84, 0xa4, 0xc4, 0xe4` 之處，也就是 `4, 36, 68, 100, 132, 164, 196, 228`。遞增量是 `0x100`，即 256。一個照單全收、看到偏移量就記錄的處理階段，會報告八個欄位，以及一個至少 232 位元組的結構。列表是對的，結論是錯的。

`fold_unrolled()` 套用一條規則。在同一個迴圈內，取出透過同一個基底暫存器的同寬度存取。它們的偏移量相隔 `d`，這裡是 32。如果迴圈步進是 `k * d`，而且恰好有 `k` 個不同的偏移量，那麼這個迴圈被展開了 `k` 次，每一次存取都是同一個元素存取，位在偏移量 `(offset - lowest) mod d`。這裡 `256 = 8 * 32`，共有八個偏移量，所以八次載入全部折疊到偏移量 4，而步幅證據記錄了 `offset-delta 32`、`unrolled 32` 與 `loop-step 256`。位在 `0xe0` 的純量收尾迴圈，則從 `shlq $0x5, %rdx` 加上 `scale 32`，從 `addq $0x20, %rdx` 加上 `loop-step 32`。這五個值的最大公因數是 32。

圖中有一個關閉折疊的按鈕。關掉之後，`-O2` 建置會在位元組 32 之後顯示七個欄位，而且沒有大小。這種狀態，就是只相信位移量、不看迴圈的讀者會看到的東西。

## 從位元組讀出 DWARF 5

`account.c` 的 `-g` 建置帶有八個除錯區段。`.debug_info` 有 493 位元組，`.debug_abbrev` 179，`.debug_str` 230，`.debug_str_offsets` 124，`.debug_addr` 112，`.debug_line` 312，`.debug_line_str` 12，`.debug_frame` 264。DWARF 5 標準的導論把 `.debug_str_offsets`、`.debug_addr` 與 `.debug_line_str` 列為第 5 版新增的區段。`code/main.py` 裡的讀取器需要前五個。

### 單元標頭

標準第 7.5.1.1 節給出完整的編譯單元標頭：`unit_length`、`version`、`unit_type`、`address_size` 與 `debug_abbrev_offset`。`.debug_info` 的前十二個位元組是：

```text
e9 01 00 00   unit_length = 0x1e9 = 489
05 00         version = 5
01            unit_type = DW_UT_compile
08            address_size = 8
00 00 00 00   debug_abbrev_offset = 0
```

`unit_type` 這個位元組是第 5 版新增的，標準在同一節裡也這麼說。長度計算的是它自身之後的位元組，所以下一個單元會從 `4 + 489 = 493` 開始，也就是區段的結尾。`llvm-dwarfdump --debug-info` 會在它的 `Compile Unit:` 那一行印出同樣五個值，第一個測試就是解析那一行來比對。

### 縮寫

第 2.1 節說，每一筆除錯資訊項目「consists of an identifying tag and a series of attributes」（由一個識別用的標籤與一連串屬性組成）。項目本身只儲存一個縮寫代碼。這個代碼在 `.debug_abbrev`（第 7.5.3 節）中選出一筆宣告，宣告指名標籤、說明後面是否接著子項目，並列出每個屬性及其形式。這個目標檔有 14 筆宣告。這裡重要的是其中兩筆：

```text
[12] DW_TAG_structure_type  DW_CHILDREN_yes
     DW_AT_name              DW_FORM_strx1
     DW_AT_byte_size         DW_FORM_data1
     DW_AT_decl_file         DW_FORM_data1
     DW_AT_decl_line         DW_FORM_data1
[13] DW_TAG_member           DW_CHILDREN_no
     DW_AT_name              DW_FORM_strx1
     DW_AT_type              DW_FORM_ref4
     DW_AT_decl_file         DW_FORM_data1
     DW_AT_decl_line         DW_FORM_data1
     DW_AT_data_member_location  DW_FORM_data1
```

`parse_abbreviations()` 依序讀取 ULEB128 代碼、ULEB128 標籤、一個子項目位元組，然後是一對對的屬性與形式，直到遇到 `0, 0` 這一對為止。第 7.5.6 節給出形式的編碼：`data1` 是一個位元組，`ref4` 是相對於單元的 4 位元組偏移量，`strx1` 是指向字串偏移量表的 1 位元組索引，`sec_offset` 與 `data4` 是 4 個位元組，`addrx` 是指向位址表的 ULEB128 索引，`exprloc` 是一個 ULEB128 長度再加上那麼多個位元組，而 `flag_present` 完全不佔位元組。

### 手動解碼 balance 成員

`account` 的結構項目從偏移量 `0x195` 開始，位元組是 `0c 15 20 00 03`。縮寫代碼是 12，也就是結構。`DW_AT_name` 是字串索引 `0x15`，`DW_AT_byte_size` 是 `0x20` = 32，`DW_AT_decl_file` 是 0，`DW_AT_decl_line` 是 3，也就是原始碼中 `struct account {` 所在的那一行。

第二個成員項目從 `0x1a3` 開始，內容是 `0d 10 88 01 00 00 00 05 04`：

1. `0d` 是縮寫 13，一個成員。
2. `10` 是以 `strx1` 形式表示的 `DW_AT_name`：字串索引 16。
3. `88 01 00 00` 是以 `ref4` 形式表示的 `DW_AT_type`：距離單元開頭 `0x188` 的偏移量，也就是名為 `int` 的 `DW_TAG_base_type` 項目。
4. `00` 是 `DW_AT_decl_file`，`05` 是 `DW_AT_decl_line`：`account.c` 的第 5 行。
5. `04` 是 `DW_AT_data_member_location`：偏移量 4。

第 5.7.6 節說，成員項目「may have either a DW_AT_data_member_location attribute or a DW_AT_data_bit_offset attribute」（可以帶有 DW_AT_data_member_location 屬性或 DW_AT_data_bit_offset 屬性兩者之一），而整數常數「is the offset in bytes from the beginning of the containing entity」（是距離所屬實體開頭的位元組偏移量）。那個位元組與 `addl 0x4(%rax), %ecx` 裡的位移量是同一個數字，而 `compare_layouts()` 就是把兩者並排比對的函式。

### 字串與位址都要經過兩張表

字串索引 16 並不是指向 `.debug_str` 的偏移量。讀取器從單元項目取得 `DW_AT_str_offsets_base`，值為 8，再讀取 `.debug_str_offsets` 中位於 `8 + 4 * 16` 的 4 位元組項目。那個項目存放的是 `"balance"` 在 `.debug_str` 中的偏移量。位址也套用同樣的間接層。`sum_balances` 的項目以位元組 `07 07` 開頭：縮寫 7，一個子程式，接著是以 `addrx` 索引 7 表示的 `DW_AT_low_pc`。`.debug_addr` 中位於 `8 + 8 * 7` 的 8 位元組項目是 `0x30`，也就是這個函式在 `.text` 中的位址。這張表的前六個項目是六個字串字面值的位址。

在可重定位目標檔中，這兩張表都還沒有最終的值。檔案裡 `.debug_str_offsets` 的每個項目都是零，而 `.rela.debug_str_offsets` 存有 29 筆針對 `.debug_str` 的 `R_X86_64_32` 重定位，真正的偏移量放在 addend 中。`.debug_addr` 有 13 筆針對 `.text` 與 `.rodata.str1.1` 的 `R_X86_64_64` 重定位。`.debug_info` 本身有四筆重定位：縮寫偏移量、以 `.debug_str_offsets+0x8` 表示的 `DW_AT_str_offsets_base`、`DW_AT_stmt_list`，以及以 `.debug_addr+0x8` 表示的 `DW_AT_addr_base`。在讀取器解析某個區段之前，`ElfObject.relocated()` 會對 32 位元與 64 位元型別套用 `S + A`。在目標檔中，區段符號的值是 0，所以欄位收到的就是 addend。`llvm-dwarfdump` 做的是同樣的解析，這就是為什麼它的輸出顯示的名稱與位址都已經解析完每一個索引。

### 型別、函式與位置

`DwarfInfo.type_name()` 會沿著 `DW_AT_type` 參照走。`label` 成員指向一個 `DW_TAG_pointer_type`，它指向一個 `DW_TAG_const_type`，後者再指向 `char` 基本型別，因此名稱組合成 `const char *`。`type_size()` 對基本型別與結構回傳 `DW_AT_byte_size`，對指標回傳 8，對陣列則回傳元素數乘以元素大小。`type_kind()` 把基本型別的 `DW_AT_encoding` 化約成帶正負號的 `int` 或 `float`，把指標型別化約成 `pointer`，這正是比對時用的詞彙。

`DwarfInfo.functions()` 讀取六筆 `DW_TAG_subprogram` 項目。`bump` 從 `0x0` 延伸到 `0x21`，也就是 `DW_AT_low_pc` 加上 `DW_AT_high_pc` 的長度。它的堆疊框基底是 `DW_OP_reg6 RBP`，參數 `a` 的位置表達式是 `91 78`：`DW_OP_fbreg` 帶 SLEB128 值 `0x78`，也就是 -8。這正是列表在位址 `0x4` 把 `%rdi` 存進去的堆疊框槽位 `-0x8(%rbp)`。除錯資訊與指令從兩個方向描述了同一個槽位。

## 比較兩份佈局

`compare_layouts()` 走過 DWARF 的成員，尋找同一偏移量上的推斷欄位。沒有對應欄位的成員是 `no-evidence`。大小不同的欄位是 `size-mismatch`。對應欄位從未被解參考的指標成員是 `pointer-unproven`。種類不一致者，例如指令用的是整數運算、成員卻是浮點數，是 `kind-mismatch`。起點落在某個成員內部或填充內部的推斷欄位是 `unexpected`。大小則拿步幅與 `DW_AT_byte_size` 比較。

三個建置的數字，取自 `python3 code/main.py`：

| 建置 | 經由第一個參數的存取 | 欄位 | 步幅證據 | 相符的成員 | 大小 |
|---|---|---|---|---|---|
| `-O0` | 11 | 5 | `scale 32`、`call-site 32`、`call-site 64` | 5 之 5 | 32，相符 |
| `-O1` | 9 | 5 | `loop-step 32` | 5 之 5 | 32，相符 |
| `-O2` | 17 | 折疊後 5，折疊前 12 | `offset-delta 32`、`unrolled 32`、`loop-step 256`、`scale 32`、`loop-step 32` | 5 之 5 | 32，相符 |

在每一個建置中，推斷出的空隙都是位元組 1 到 3 與 10 到 15，恰好就是 DWARF 佈局的填充位元組。每個推斷欄位都位在其自身大小的倍數上，這正是 psABI 規則的要求，而 `natural_alignment_ok()` 會記錄這一點。

一次加入一個函式，畫面就會改變。只有 `bump` 時，佈局是偏移量 4 上的一個欄位，大小未知，下界是 8。`sum_balances` 加入步幅。`tag` 加入偏移量 0 與 8。`projected` 加入偏移量 16 的浮點數。`label_length` 加入偏移量 24 的指標，並證明它是指標。`main` 在 `-O0` 下加入呼叫點，在 `-O1` 與 `-O2` 下則什麼也沒加，因為編譯器把每一次呼叫都內聯了。圖會針對每個建置依這個順序逐步展示。

有三件事始終搆不著。名稱不在指令裡。限定詞 `const` 不在指令裡。`label` 所指向的型別，從字串迴圈裡的 `leaq 0x1(%rcx), %rcx` 只能得知「元素相隔 1 個位元組」，這與 `char` 相容，也與 `unsigned char` 和 `_Bool` 相容。在 `-O1` 下，偏移量 0 那個位元組的正負號未知，因為 `cmpb $0x6c, (%rdi)` 比較時不做延伸。處理階段在那裡回報 `int8`，在 `-O0` 下則回報 `i8`，因為 `movsbl` 會做符號延伸。這些就是第 35 課記錄為未知項的事實。

## C++ 物件

`shapes.cpp` 定義了帶有虛擬解構子、純虛擬 `area()` 與虛擬 `name()` 的 `Shape`，以及衍生自 `Shape` 並加上兩個 `int` 成員的 `Rect`。在 x86-64 Linux 上，clang 如何佈局這些東西，由 Itanium C++ ABI 規範。

### 修飾名稱

ABI 第 5.1.2 節說「a name is mangled by prefixing `_Z` to an encoding of its name」（名稱的修飾方式是在其名稱編碼前加上 `_Z`）。這個目標檔有 19 個這樣的符號。`_ZNK4Rect4areaEv` 讀作：`_Z`，接著 `N` 表示巢狀名稱，`K` 表示 const 成員函式，`4Rect` 與 `4area` 是帶長度前綴的原始名稱，`E` 結束巢狀名稱，`v` 表示空的參數列表。`llvm-cxxfilt` 印出 `Rect::area() const`。`_Z8describeRK5Shapei` 是 `describe(Shape const&, int)`：`R` 是參考，`K` 是 const，`5Shape` 是類別，`i` 是 `int`。第 5.1.4 節的特殊名稱是：`_ZTV` 代表 vtable，`_ZTI` 代表 typeinfo，`_ZTS` 代表 typeinfo 的名稱字串。建構子與解構子是 `C1`、`C2`、`D0`、`D1` 與 `D2`，所以 `_ZN4RectD0Ev` 與 `_ZN4RectD2Ev` 都印成 `Rect::~Rect()`：刪除型解構子與基底物件解構子共用同一個原始名稱。

`code/main.py` 裡的 `Demangler` 涵蓋這個子集，外加第 5.1.5.2 節的內建型別代碼與第 5.1.10 節的 `S_` 替換。測試對全部 19 個名稱執行它，並與擷取下來的 `llvm-cxxfilt --no-strip-underscore` 輸出比對。這個旗標在 macOS 上很重要，因為那裡的工具預設會去掉一個開頭底線，然後就認不出 `Z8describe...`。

### 從重定位讀出 vtable

ABI 第 2.5.2 節依序列出虛擬表的組成：虛擬呼叫偏移量、虛擬基底偏移量、到頂端的偏移量（offset to top）、typeinfo 指標，然後是虛擬函式指標。位址點（address point），也就是物件的 vptr 所存的值，是第一個函式指標的位址（第 2.6.2 節）。`Rect` 沒有虛擬基底，所以它的表是到頂端的偏移量、typeinfo，然後是函式。

符號 `_ZTV4Rect` 大小是 0x30 位元組，六個 8 位元組槽位。在目標檔中每個位元組都是零。內容放在 `.rela.data.rel.ro._ZTV4Rect` 裡：

```text
0000000000000008 R_X86_64_64              _ZTI4Rect
0000000000000010 R_X86_64_64              _ZN4RectD2Ev
0000000000000018 R_X86_64_64              _ZN4RectD0Ev
0000000000000020 R_X86_64_64              _ZNK4Rect4areaEv
0000000000000028 R_X86_64_64              _ZNK4Rect4nameEv
```

槽位 0 存放到頂端的偏移量，值為 0，不需要重定位。槽位 1 是 typeinfo。位址點在 `+16`。從那裡算起，槽位 0 是完整物件解構子，槽位 1 是刪除型解構子，槽位 2 是 `area`，槽位 3 是 `name`。`read_vtable()` 讀取符號大小、落在其範圍內的重定位，以及偏移量 0 的那個零。`Shape` 的表形狀相同，只是槽位 2 放的是 `__cxa_pure_virtual`，也就是純虛擬呼叫會抵達的執行期函式。

### RTTI

第 2.9.4 節把 `std::type_info` 描述為一個 vptr 後面接著一個指向修飾型別名稱的指標，並列出各衍生類別。`_ZTI4Rect` 有三筆重定位：`_ZTVN10__cxxabiv120__si_class_type_infoE+0x10`、`_ZTS4Rect` 與 `_ZTI5Shape`。第一筆是 `__si_class_type_info` 的 vtable，ABI 對「只有一個位於偏移量零的公開非虛擬基底」的型別使用這個類別，而 `+0x10` 是那個 vtable 的位址點。第二筆指向字串 `4Rect`，也就是修飾後的型別名稱，而對 `type_info` 呼叫 `name()` 回傳的正是這個字串。第三筆是基底。`_ZTI5Shape` 使用 `__class_type_info`，沒有基底指標。`read_typeinfo()` 回傳這三項事實。

### 虛擬呼叫

`-O0` 下的 `describe` 做了一次虛擬呼叫：

```text
       f: 48 8b 7d f8                  	movq	-0x8(%rbp), %rdi
      13: 48 8b 07                     	movq	(%rdi), %rax
      16: ff 50 10                     	callq	*0x10(%rax)
```

第一個 `movq` 載入物件指標。第二個讀取物件偏移量 0 處的 8 個位元組，也就是 vptr，因為 ABI 把它放在有虛擬函式之類別的最前面。`callq` 經由 vptr 後方 `0x10` 處進行呼叫，而 `0x10 / 8` 就是槽位 2。`find_virtual_calls()` 比對這個模式並回報兩個候選：來自 `_ZTV4Rect` 的 `Rect::area() const`，以及來自 `_ZTV5Shape` 的 `__cxa_pure_virtual`。實際執行哪一個取決於物件，這也是這次呼叫為何是間接呼叫。

DWARF 記錄了同一個槽位。兩個類別中 `area` 的 `DW_TAG_subprogram` 項目都帶有 `DW_AT_vtable_elem_location (DW_OP_constu 0x2)`，`name` 帶的是槽位 3，解構子帶的是槽位 0。`Rect` 是 16 位元組的 `DW_TAG_structure_type`，帶有一筆指向偏移量 0 之 `Shape` 的 `DW_TAG_inheritance` 項目，以及位於 8 的成員 `w` 與位於 12 的成員 `h`。`Shape` 是 8 位元組，只有一個人工成員 `_vptr$Shape`。兩條獨立的推導都得出 `area` 位於槽位 2：重定位表與除錯項目。

在 `-O1` 下，目標檔根本沒有 vtable。`main` 把 `Rect` 建構成區域變數，所以編譯器在編譯期就解析了 `r.name()` 與 `describe(r, 2)` 並把它們內聯。沒有任何東西取用這張表的位址，所以表不會被產生。`describe` 仍然包含 `movq (%rdi), %rax` 與 `callq *0x10(%rax)`，因為它的參數可以是任何 `Shape`。缺少 vtable 是關於某一個目標檔的事實，而測試 `test_the_optimised_object_keeps_the_call_pattern_but_drops_the_vtables` 會檢查這兩半。

Microsoft ABI 在上述每一個細節上都不同。裝飾名稱以 `?` 開頭並編碼呼叫慣例，所以以 C++ `__cdecl` 編譯的 `void test(void)` 是 `?test@@ZAXXZ`。RTTI 定位器以 `_RTTICompleteObjectLocator` 的形式放在 `vfptr[-1]`，符號則是代表 vftable 的 `??_7` 與代表定位器的 `??_R4`。Microsoft 自己的文件說，「no standards for C++ naming between compiler vendors」（各編譯器廠商之間沒有 C++ 命名的標準）。這一課的測試資料只有 Itanium。

## 各工具如何呈現還原出的型別

下表中每一列提到的輸出，都是在這台機器上產生並擷取到 `code/fixtures/tools/` 的。本機未安裝之工具的那幾列，描述的是它們的文件，並且會註明。

| 工具 | 版本、授權 | 型別存放在哪裡 | 在我們的測試資料上 |
|---|---|---|---|
| Ghidra | 12.1.4，2026-09-21，Apache-2.0 | Data Type Manager，含內建、使用者定義與衍生型別；`.gdt` 封存檔；程式用到的型別會被複製進程式中 | 有 DWARF：`/DWARF/account.c/account size=32 align=8` 與 `a->balance = by + a->balance;`。沒有：`*(int *)(param_1 + 4)` 搭配 `long param_1`、`tag(char *param_1)`，以及 `*(char **)(param_1 + 0x18)` |
| IDA Pro | 9.4，2026-07-13，商業授權；IDA Free 限非商業用途，雲端反編譯器只支援 x86 | Local Types 視窗、`.til` 型別函式庫，DWARF 與 PDB 匯入到 `dwarf` 或 `pdb` 資料夾 | 未安裝。僅依文件 |
| Binary Ninja | 6.0，2026-09-03，商業授權，有 Free 版 | 型別編輯、標頭匯入與匯出、型別封存檔、來自 DWARF 與 PDB 的除錯資訊、型別函式庫、平台型別 | 未安裝。僅依文件 |
| radare2 | 6.2.4，2026-10-05，LGPLv3 | `ts`、`tsc`、`afvd` | 在 `bin.dbginfo=true` 下，`ts` 與 `tsc account` 對可重定位目標檔什麼都沒印；`pdf` 顯示 `mov dword [rax + 4], ecx`，並附上來自 DWARF 的原始碼行註解 |
| rizin | 0.9.1，2026-06-29，核心為 LGPL | `ts`、`tsc`、`afvd` | `tsc account` 從 DWARF 印出 `struct account { char kind; int balance; short code; double rate; const char *label; };`；沒有 `-g` 的建置只列出它內附的標頭型別 |
| lldb | lldb-1703.0.236.21 | `image lookup -t` | 從 ELF 目標檔得到 `byte-size = 32` 與完整的 `compiler_type` 文字 |
| gdb | 本機未安裝 | `ptype /o` 會印出「the offsets and sizes of fields in a struct」（結構中欄位的偏移量與大小），並標出空洞 | 僅依文件 |
| pyelftools | 0.33，公有領域 | 建立在 `.debug_info` 之上的 Python API | 一支 43 行的腳本印出同樣五個成員與 `unit version 5` |
| llvm-dwarfdump | Apple LLVM 17.0.0 | `--debug-info`、`--debug-abbrev`、`--debug-str-offsets` | 每一個讀取器測試的基準答案 |

Ghidra 在沒有 DWARF 時的輸出，展示了同樣兩條規則在運作。它的反編譯器把 `char *` 指派給 `tag` 的參數，因為這個函式透過它比較一個位元組；把 `char **` 指派給 `0x18` 的欄位，因為 `label_length` 對載入的值解參考並比較位元組。這正是這一課的處理階段所套用的兩條規則：寬度來自指令，指標來自解參考。Ghidra 的反編譯器文件說，p-code varnode「do not necessarily have a data-type associated with them」（不一定帶有關聯的資料型別），而反編譯器透過傳播「ultimately assigns a formal data-type」（最終指派一個正式的資料型別）。「Infer constant pointers」這個選項把同樣的傳播延伸到常數。Ghidra 12.1 在反編譯器中加入了位元欄位還原，這一課的測試資料沒有用到這項功能。

手工製作的表是故事的另一半。Ghidra 的 Data Type Manager、IDA 的 Local Types、Binary Ninja 的型別封存檔以及 rizin 的 `td`，都讓你能依照還原出的佈局替結構定型，然後看著反編譯器重新呈現。處理階段告訴你該定義什麼型別，以及哪些欄位是你在猜的。

搭配 Ghidra provider 的 rea 6.5.0 會把反編譯器的文字當成一筆紀錄回傳。Ghidra 那一列的所有內容都適用於它，而這筆紀錄帶著型別名稱，卻不帶產生這些名稱的證據。對同一份列表執行 `python3 code/main.py infer`，就能拿到那份證據。

## 型別推斷研究

這裡的處理階段是型別推斷系統中「產生約束」的那一半，並且只限於從一個參數出發所觸及的單一結構。這個領域已經走得更遠。

- TIE（Lee、Avgerinos、Brumley，NDSS 2011）把型別重建表述為在二進位 IR 上的約束產生與求解，量測了保守性與精確度，並在 87 個 coreutils 程式上與一款商業反編譯器比較。
- Retypd（Noonan、Loginov、Cok，PLDI 2016）加入了子型別、多型與遞迴型別，並回報以 98% 的召回率重建指標的 `const` 標註。GrammaTech 名下有一個開源實作。
- OSPREY（Zhang 等人，IEEE S&P 2021）把每個記憶體位置當成一個隨機變數，推斷出機率最高的型別。
- DIRTY（Chen 等人，USENIX Security 2022）與 ReSym（Xie 等人，CCS 2024）用學習得來的模型對反編譯器輸出做後處理，ReSym 回報在完整結構佈局上有 72.9% 的精確度。
- RecStruct（Chen 等人，USENIX Security 2026）不靠反編譯器就能還原巢狀結構，做法是流程不敏感的符號執行，加上對堆疊槽位的 union-find。

堆疊上的結構是這一課的處理階段第一個跳過的東西。在 `-O1` 下，`main` 把 `rows` 放在堆疊上，內聯後的程式碼讀取 `0x24(%rsp)`、`0x40(%rsp)`、`0x48(%rsp)`、`0x30(%rsp)` 與 `0x38(%rsp)`。這些偏移量對 32 取模後是 4、0、8、16 與 24：同一個結構，卻沒有可以作為起點的參數。練習實驗室會要求你把它還原出來。

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/41-recovering-data-and-types
python3 code/main.py
npx tsx code/main.ts
```

輸出是一份含五個部分的 JSON 報告。`dwarf` 存放 `-O0` 目標檔的單元標頭、結構與函式。`oracles` 存放 psABI 規則佈局、`ctypes` 佈局、DWARF 佈局、原生執行結果，以及一個 `agree` 旗標。`builds` 存放三個目標檔各自的存取、推斷佈局與比對結果。`cxx` 存放解修飾後的名稱、兩張 vtable、兩筆 typeinfo 紀錄、虛擬呼叫，以及 DWARF 槽位。`tools` 列出擷取下來的工具輸出。

預期的形狀：

```json
{
  "dwarf": {"unit": {"unitLength": 489, "version": 5, "unitType": "DW_UT_compile", "addressSize": 8, "abbrevOffset": 0}, "...": "..."},
  "oracles": {"agree": true, "psabiRules": {"size": 32, "align": 8, "...": "..."}, "...": "..."},
  "builds": {
    "O0": {"layout": {"stride": 32, "size": 32, "gaps": [1, 2, 3, 10, 11, 12, 13, 14, 15], "...": "..."}, "comparison": {"matches": 5, "members": 5, "...": "..."}},
    "O1": {"...": "..."},
    "O2": {"...": "..."}
  },
  "cxx": {"virtualCalls": [{"slot": 2, "candidates": {"Shape": "__cxa_pure_virtual", "Rect": "_ZNK4Rect4areaEv"}, "...": "..."}], "...": "..."}
}
```

依這個順序閱讀 `code/main.py`：

1. `ElfObject` 讀取區段、符號與重定位，而 `relocated()` 對除錯區段套用 `S + A`。
2. `parse_abbreviations()` 與 `DwarfInfo._parse_unit()` 讀取標頭、縮寫表與項目，然後經由那兩張表解析 `strx` 與 `addrx`。
3. `DwarfInfo.struct_layouts()` 與 `functions()` 把項目轉成 `StructLayout` 與 `FunctionInfo` 紀錄，並用到 `type_name()`、`type_size()` 與 `type_kind()`。
4. `parse_listing()`、`parse_memory()` 與 `access_width()` 讀取 `llvm-objdump` 的文字。
5. `trace_function()` 是抽象狀態機，`fold_unrolled()` 與 `infer_layout()` 則把存取轉成佈局。
6. `compare_layouts()` 產生狀態列，`sysv_layout()` 與 `ctypes_layout()` 是另外兩個基準。
7. `Demangler`、`read_vtable()`、`read_typeinfo()` 與 `find_virtual_calls()` 負責 C++ 目標檔。

另外還有四個指令。`python3 code/main.py dwarf FILE.o` 會印出任何 DWARF 5 可重定位目標檔的結構與函式。`python3 code/main.py infer LISTING.txt [FILE.o]` 對一份列表執行處理階段，若附上目標檔，就與其 DWARF 比對。`python3 code/main.py demangle NAME...` 與 `python3 code/main.py vtable FILE.o` 負責 C++ 那一半。

## 框架應用

在你自己建置的新目標檔上：

1. 擷取目標檔的 `llvm-objdump -d -r`，並把它和目標檔放在一起。處理階段讀的是那份文字。
2. 對列表執行 `python3 code/main.py infer`。先讀見證（witnesses）那一行：它指名哪些函式的第一個參數被當成記憶體基底使用。如果少了某個函式，代表它的參數從未抵達記憶體運算元，或是經由處理階段沒有追蹤的路徑抵達。
3. 逐一讀取每個欄位及其存取次數。一次存取就是一個見證。只有單一見證的欄位，請記錄為「推斷」。
4. 讀步幅證據。`call-site` 或 `scale` 項目是強證據。只有一筆 `loop-step`、沒有其他種類的證據是弱證據，因為展開過的迴圈回報的是好幾個元素的步進。如果出現 `unrolled`，就手動檢查那次折疊。
5. 如果有 `-g` 建置，就執行比對，並閱讀每一列不是 `match` 的結果。`no-evidence` 列指名的是沒有任何函式碰過的成員。`unexpected` 列指名的是處理階段無法定位的存取。
6. 把這份佈局以結構的形式輸入你的工具的型別管理器，並記錄哪些欄位、名稱與種類是猜測。

讓三個基準隨手可得。當規則、`ctypes` 與 DWARF 對你寫的某個佈局意見不一時，你找到的是一個 packed 結構、一個位元欄位，或是一個規則不同的目標平台。

## 互動實驗

### 實驗 A：解碼成員項目

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/41-recovering-data-and-types/code
python3 -q
```

執行：

```python
from main import *
elf = load_object("account-x86_64-O0-g.o")
dwarf = DwarfInfo(elf)
dwarf.header()
elf.section(".debug_info").data[0x1a3:0x1ac].hex(" ")
dwarf.dies[0x1a3].attributes
dwarf.type_name(dwarf.type_of(dwarf.dies[0x1a3]))
```

在看字典之前，先用縮寫 13 在紙上解碼這九個位元組。接著讀取未經重定位的原始區段 `elf.section(".debug_str_offsets").data[8:16].hex()`，以及重定位後的 `elf.relocated(".debug_str_offsets")[8:16].hex()`，並解釋兩者的差異。

### 實驗 B：追蹤一個函式

```python
listing = load_listing("account-x86_64-O0-g.objdump.txt")
trace = trace_function("label_length", listing["label_length"])
[(hex(a.address), a.root, a.offset, a.width, a.kind) for a in trace.accesses]
trace.pointer_uses
trace_function("sum_balances", listing["sum_balances"]).loops
```

執行之前，先寫下是哪一次存取證明了偏移量 24 是指標。然後對 `-O1` 列表執行同樣幾行，並在 `trace.increments` 中找出 `leaq 0x1(%rcx), %rcx`。

### 實驗 C：折疊向量化迴圈

```python
o2 = load_listing("account-x86_64-O2-g.objdump.txt")
trace = trace_function("sum_balances", o2["sum_balances"])
sorted({a.offset for a in trace.accesses})
folded, evidence = fold_unrolled(trace, trace.accesses)
sorted({a.offset for a in folded}), [(e.kind, e.value, e.text) for e in evidence]
```

接著執行 `analyze_build("O2", fold=False)["comparison"]`，數一數 `unexpected` 列有幾筆。修改折疊規則，讓它要求迴圈步進恰好是 `k * d` 且 `k` 至少為 2，並確認 `-O1` 的迴圈（只有一次存取、步進 32）不會被動到。

### 實驗 D：vtable 與名稱

```python
shapes = load_object("shapes-x86_64-O0-g.o")
read_vtable(shapes, "_ZTV4Rect")
read_typeinfo(shapes, "_ZTI4Rect")
demangle("_ZNK4Rect4areaEv"), demangle("_Z8describeRK5Shapei")
find_virtual_calls(load_listing("shapes-x86_64-O0-g.objdump.txt"), [read_vtable(shapes, "_ZTV5Shape"), read_vtable(shapes, "_ZTV4Rect")])
```

在紙上從 `callq *0x10(%rax)` 算出槽位，再用 `DwarfInfo(shapes).struct("Rect").virtual_methods` 確認。然後載入 `shapes-x86_64-O1-g.o`，試著對它執行 `read_vtable`。閱讀 `ElfError`，並解釋為什麼這個符號不存在。

## 練習實驗

還原 `-O1` 下 `main` 裡的堆疊結構。

要求：

- 擴充 `trace_function()`，讓堆疊框槽位區域可以成為根。用從 `.data.rel.ro` 填滿 `0x0(%rsp)` 到 `0x5f(%rsp)` 的 `movaps` 儲存來當起點，那正是 `rows` 的 96 位元組初始值。
- 把內聯後的存取 `0x24(%rsp)`、`0x40(%rsp)`、`0x48(%rsp)`、`0x30(%rsp)` 與 `0x38(%rsp)` 歸屬到那個根，並回報它們對某個候選步幅取模後的偏移量。
- 從 `0x120` 到 `0x12c` 的迴圈推導出步幅 32，其中 `%r14` 從 4 開始，每次推進 `0x20` 直到 `0x64`，並說明迴圈上界 `0x64` 就是三個元素加上欄位偏移量。
- 把結果與 DWARF 佈局比對，達到五筆相符，並記錄哪些種類仍未證明。
- 加一個測試：當堆疊框的根被歸屬到某個參數時，測試就失敗。

成功的標準是：對 `-O1` 列表執行 `python3 code/main.py infer` 時，`main` 以帶有堆疊框根的見證身分被列出，而且比對結果光靠 `main` 就顯示五筆相符。

## 課程產物

這一課附有 `outputs/skill-recovering-data-and-types.md`。用它把一份列表與一個可選的除錯建置，轉成一份結構佈局：每個欄位都有證據、步幅附上其來源、與 DWARF 的比對，以及仍然未知之事的清單。它要求存取表、步幅證據、折疊檢查、有 DWARF 時的 DWARF 基準，以及一份聲明，說明哪些名稱與限定詞是任何指令都無法提供的。

## 驗證成果

執行示範與確定性的測試組：

```bash
cd phases/13-tools-and-protocols/41-recovering-data-and-types
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

驗證應該證明：

- 單元標頭、14 筆縮寫與五個成員偏移量都與 `llvm-dwarfdump` 一致
- 名稱經由重定位後的 `.debug_str_offsets` 表取得，而單元的 `str_offsets_base` 與 `addr_base` 都是 8
- 六個函式帶有 dump 所顯示的範圍、`DW_OP_reg6 RBP` 與 `DW_OP_fbreg` 位置，而且它們的起始位址等於列表中各函式的開頭
- 沒有 `.debug_info` 的目標檔會拋出例外，而 LEB128 解碼器會把 `0x78` 處理成 -8
- `pyelftools` 與 `lldb` 印出的佈局與讀取器相同
- psABI 規則、`ctypes`、DWARF 與原生執行都給出偏移量 `0, 4, 8, 16, 24` 與大小 32，而重新排序後的結構是 24 位元組
- 列表解析器在 `bump` 中讀到 13 道指令，把 `R_X86_64_PLT32 bump-0x4` 附到 `0x194` 的呼叫上，並在 `0x72` 找到向後跳躍
- 記憶體運算元、寬度、種類與正負號都能從 AT&T 文字與助憶符解碼出來
- `-O0` 下的 `bump` 從堆疊框槽位讀回它的指標，並在偏移量 4 做了三次存取
- 步幅在 `-O0` 下來自 `shlq $0x5`，在 `-O1` 下來自 `addq $0x20, %rdx`，在 `-O2` 下來自以步進 256 折疊的八次載入
- `label_length` 透過解參考證明偏移量 24 的指標
- `-O0` 下 `main` 以偏移量 0、`0x20` 與 `0x40` 傳遞同一個堆疊框物件，`-O1` 下則除了 `printf` 什麼都不呼叫
- 每個建置都與五個成員中的五個相符，大小為 32，空隙等於 DWARF 的填充
- 不折疊時，`-O2` 建置會在位元組 32 之後回報七個欄位，而且沒有大小
- 解修飾器重現了全部 19 個 `llvm-cxxfilt` 字串
- 兩張 vtable、兩筆 typeinfo 紀錄，以及 `0x16` 的虛擬呼叫都解析到槽位 2，而 DWARF 也同意
- `-O1` 的 C++ 目標檔保留了呼叫模式，但沒有 vtable
- Ghidra、rizin 與 radare2 的擷取結果在有 DWARF 時顯示結構，沒有時顯示原始偏移量
- 互動圖嵌入的資料與分析產生的資料相同

## 生產環境的失敗模式

| 失敗 | 薄弱的工具回報什麼 | 分析必須證明什麼 |
|---|---|---|
| 展開過的迴圈 | 八個相隔 32 位元組的欄位，以及一個 232 位元組的結構 | 迴圈步進 256 等於 8 乘以偏移差 32，所以是偏移量 4 上的一個欄位 |
| 從單一遞增讀出步幅 | 從 `addq $0x100` 得出 `sizeof` 256 | 所有步幅來源的最大公因數，包含純量收尾的 `addq $0x20` |
| 把 8 位元組欄位稱為指標 | 偏移量 24 的 `void *` | 之後有某次存取把載入的值當成基底，否則種類維持 `int64` |
| 把指標稱為整數 | 偏移量 24 的 `long` | `0xfb` 的解參考，記錄為指標證明 |
| 窄比較 | 帶正負號的 `char` | `cmpb` 不帶正負號；只有 `movsbl` 或 `movzbl` 才帶 |
| 假設五個函式共用同一個型別 | 一個沒有別名證據的結構 | `main` 中傳遞同一個堆疊框物件的呼叫點，或分析者明確的斷言 |
| 以索引從 `.debug_str` 讀字串 | 從可重定位目標檔讀出亂碼名稱 | `str_offsets_base` 加上重定位後的 `.debug_str_offsets` 項目 |
| 把位址當成數字讀 | 每個函式的 `low_pc` 都是 0 | 經由重定位後的 `.debug_addr` 表解析 `addrx` |
| DWARF 4 目標檔 | 讀取器把標頭解析錯 | 檢查標頭的第二個欄位版本；第 4 版沒有 `unit_type` 位元組 |
| 缺少 vtable | 「這個類別沒有虛擬函式」 | `-O1` 目標檔內聯了每一次呼叫；`-O0` 目標檔有這張表及其重定位 |
| 從錯誤的基底讀 vtable 槽位 | 槽位編號差了二 | 位址點在符號之後 16 位元組，位於到頂端的偏移量與 typeinfo 之後 |
| 修飾名稱被去掉底線 | `Z8describeRK5Shapei` 原封不動 | 在 macOS 上用 `--no-strip-underscore`，或使用會檢查 `_Z` 的解修飾器 |
| 依某個工具的猜測替結構定型 | 把 `char *param_1` 當成欄位型別 | 把寬度與解參考寫成證據，並把名稱標記為猜測 |

## 維運準則

從一次存取還原一個欄位，從一個迴圈還原一個步幅，並為每一項附上對應的指令。在相信超過步幅的偏移量之前，先折疊展開過的迴圈。透過縮寫與重定位後的表來讀 DWARF，絕不要以索引直接讀進字串區段。逐欄位比對，並把每個沒有證據的成員、每個未證明的指標，以及每個名稱都寫成未知。在 C++ 目標檔中，從重定位讀出 vtable，從呼叫讀出槽位，再用 DWARF 確認你讀到的槽位。

## 延伸閱讀

- [System V Application Binary Interface, AMD64 Architecture Processor Supplement，第 3.1.2 節：Data Representation](https://gitlab.com/x86-psABIs/x86-64-ABI)
- [Procedure Call Standard for the Arm 64-bit Architecture (AAPCS64)，第 5.10 節：Composite Types](https://github.com/ARM-software/abi-aa/blob/main/aapcs64/aapcs64.rst)
- [Writing ARM64 code for Apple platforms](https://developer.apple.com/documentation/xcode/writing-arm64-code-for-apple-platforms)
- [Intel 64 and IA-32 Architectures Software Developer's Manual，第 1 卷第 3.7.5 節：Specifying an Offset](https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html)
- [DWARF Debugging Information Format Version 5，第 2.1、5.7.6、7.5.1.1、7.5.3、7.5.6 節](https://dwarfstd.org/doc/DWARF5.pdf)
- [Itanium C++ ABI，第 2.5 節（Virtual Table Layout）、2.9 節（Run-Time Type Information）、5.1 節（External Names）](https://itanium-cxx-abi.github.io/cxx-abi/abi.html)
- [Microsoft Learn：Decorated names](https://learn.microsoft.com/en-us/cpp/build/reference/decorated-names?view=msvc-170) 與 [Name Decoration](https://learn.microsoft.com/en-us/cpp/error-messages/tool-errors/name-decoration?view=msvc-170)
- [llvm-dwarfdump 指令指南](https://llvm.org/docs/CommandGuide/llvm-dwarfdump.html) 與 [llvm-cxxfilt 指令指南](https://llvm.org/docs/CommandGuide/llvm-cxxfilt.html)
- [Python ctypes：結構佈局、sizeof、alignment](https://docs.python.org/3/library/ctypes.html)
- [Ghidra Data Type Manager](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Features/Base/src/main/help/help/topics/DataTypeManagerPlugin/data_type_manager_description.htm)、[Decompiler Concepts](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Features/Decompiler/src/main/help/help/topics/DecompilePlugin/DecompilerConcepts.html)、[Decompiler Options](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Features/Decompiler/src/main/help/help/topics/DecompilePlugin/DecompilerOptions.html)，以及 [Ghidra 12.1.4 發布](https://github.com/NationalSecurityAgency/ghidra/releases/tag/Ghidra_12.1.4_build)
- [IDA 9.1 使用者指南：Types](https://docs.hex-rays.com/9.1/user-guide/types)、[IDA 9.4 發布文章](https://hex-rays.com/blog/ida-9.4-release-a-new-dyld-shared-cache-swift-analysis-new-teams-add-on-and-more-)，以及 [IDA Free](https://hex-rays.com/ida-free)
- [Binary Ninja 使用者指南：Types](https://docs.binary.ninja/guide/types/) 與 [Binary Ninja 6.0 Krypton](https://binary.ninja/2026/09/03/binary-ninja-6.0-krypton.html)
- [radare2 6.2.4 發布](https://github.com/radareorg/radare2/releases/tag/6.2.4) 與 [rizin v0.9.1 發布](https://github.com/rizinorg/rizin/releases/tag/v0.9.1)
- [GDB 手冊：Examining the Symbol Table，ptype /o](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Symbols.html)
- [PyPI 上的 pyelftools](https://pypi.org/project/pyelftools/)
- [Lee, Avgerinos, Brumley, "TIE: Principled Reverse Engineering of Types in Binary Programs" (NDSS 2011)](https://www.ndss-symposium.org/ndss2011/tie-principled-reverse-engineering-of-types-in-binary-programs/)
- [Noonan, Loginov, Cok, "Polymorphic Type Inference for Machine Code" (PLDI 2016)](https://arxiv.org/abs/1603.05495) 與 [retypd 儲存庫](https://github.com/GrammaTech/retypd)
- [Zhang et al., "OSPREY: Recovery of Variable and Data Structure via Probabilistic Analysis for Stripped Binary" (IEEE S&P 2021)](https://ieeexplore.ieee.org/document/9519451/)
- [Chen et al., "Augmenting Decompiler Output with Learned Variable Names and Types" (USENIX Security 2022)](https://www.usenix.org/conference/usenixsecurity22/presentation/chen-qibin)
- [Xie et al., "ReSym: Harnessing LLMs to Recover Variable and Data Structure Symbols from Stripped Binaries" (CCS 2024)](https://dl.acm.org/doi/10.1145/3658644.3670340)
- [Chen et al., "RecStruct" (USENIX Security 2026)](https://www.usenix.org/conference/usenixsecurity26/presentation/chen-yuxin)
