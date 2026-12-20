# 程式剖析：從零寫一個 ELF 讀取器

> 一個編譯好的程式，是一組互相指向的表。自己寫的讀取器，產出的結果你可以一個位元組一個位元組地核對。

**類型：** 實作
**程式語言：** Python (stdlib), TypeScript, C (fixture only)
**先修單元：** 階段 0 · 01（開發環境），並已安裝 clang；Python 3.10 或更新版本；十六進位算術
**時間：** 約 120 分鐘

## 學習目標

- 說明本系列每個目標都適用的授權規則，以及 17 U.S.C. 1201(f) 的四項限制。
- 用 `struct.unpack` 讀出 ELF 標頭、區段標頭表，以及兩個字串表。
- 用 gABI 與 x86-64 psABI 裡的名稱，解碼 `.symtab` 項目與 `.rela` 紀錄。
- 回傳某個具名函式的確切位元組，並把每個檔案偏移對應到擁有它的結構。
- 讀取程式標頭，並透過 `PT_LOAD` 把虛擬位址對應到檔案偏移。
- 讀取 Mach-O 目的檔的載入命令，並說出每一個對應到哪個 ELF 概念。

## 開始之前：授權與法律

第 32 到 36 課的每個目標，都是你自己寫、自己編譯的程式。原始碼是 `code/fixtures/ledger.c`，四個簡短的 C 函式。原始碼、編譯命令，以及它產生的目的檔，全都屬於你。沒有授權條款要讀，沒有保護機制要繞過，也不會打開任何第三方的程式碼。本系列從不涵蓋軟體保護、授權檢查，或不屬於你的程式。

這條規則之所以存在，是因為法律把反組譯當成複製。在 *Sega Enterprises Ltd. v. Accolade, Inc.*, 977 F.2d 1510 (9th Cir. 1992) 一案中，法院認定反組譯過程中產生的中間複本，屬於著作權法上的複製。接著又認定：「where disassembly is the only way to gain access to the ideas and functional elements embodied in a copyrighted computer program and where there is a legitimate reason for seeking such access, disassembly is a fair use of the copyrighted work, as a matter of law.」（當反組譯是取得受著作權保護之電腦程式所蘊含的概念與功能元素的唯一途徑，且尋求這種取得有正當理由時，依法而言，反組譯構成對該著作的合理使用。）

第二個案子是 *Sony Computer Entertainment, Inc. v. Connectix Corp.*, 203 F.3d 596 (9th Cir. 2000)。Connectix 在開發模擬器時複製了 PlayStation 的 BIOS，法院認定那些複本屬於合理使用。兩個案子保護的都是研究本身，都不保護最終產品裡被複製的程式碼。

有兩部法規劃出界線。17 U.S.C. 1201(f) 允許「has lawfully obtained the right to use a copy of a computer program」（已合法取得電腦程式複本使用權）的人規避存取控制，「for the sole purpose of identifying and analyzing those elements of the program that are necessary to achieve interoperability of an independently created computer program with other programs」（唯一目的是辨識並分析該程式中，為使獨立開發的電腦程式能與其他程式互通所必要的元素）。四項限制層層疊加：合法的複本、互通性的目的、這些元素原本並非「readily available」（容易取得），以及分析本身在其他方面不構成侵權。1201(f) 條只是反規避規則的例外。複製的問題仍然交由合理使用判斷。

在歐盟，Directive 2009/24/EC 第 5(3) 條涵蓋研究。有權使用複本的人可以「observe, study or test the functioning of the program in order to determine the ideas and principles which underlie any element of the program」（觀察、研究或測試程式的運作，以判定程式任何元素背後的概念與原理）。這項權利適用於載入、顯示、執行、傳輸或儲存程式的過程中。

第 6 條允許在未經權利人授權的情況下進行反編譯，前提是它「indispensable to obtain the information necessary to achieve the interoperability of an independently created computer program」（為取得使獨立開發的電腦程式達成互通所必要的資訊而不可或缺）。條件與 1201(f) 相同：由被授權人執行這些行為、資訊原本並非容易取得，而且行為限於必要的部分。第 6(2) 條禁止把結果用於任何其他目的，或用於表達上實質相似的程式。第 8 條規定，違反第 6 條或第 5(3) 條的契約條款無效。

| 來源 | 允許什麼 | 條件 |
|---|---|---|
| 17 U.S.C. 1201(f) | 為分析程式而規避存取控制 | 合法複本、互通性目的、資訊並非容易取得、不構成侵權 |
| Directive 2009/24/EC Art. 5(3) | 觀察、研究與測試執行中的程式 | 有權使用該複本，行為在正常載入與執行的範圍內 |
| Directive 2009/24/EC Art. 6 | 反編譯 | 被授權人、互通性目的、資訊並非容易取得、限於必要部分 |
| *Sega v. Accolade* | 反組譯構成合理使用 | 是取得概念與功能元素的唯一途徑，且有正當理由 |
| *Sony v. Connectix* | 逆向工程過程中的中間複本 | 最終產品不構成侵權 |

這些筆記來自法規條文與判決書，不構成法律意見。當未來的目標不是你自己的，請在打開檔案之前取得書面授權，並把授權和你的證據放在一起保存。《Reverse Engineering 101》手冊第 2.1 節列出完整的引註與歐盟法院（CJEU）的判例。

## 問題所在

你編譯了 `ledger.c`，並對目的檔執行 `llvm-objdump -t`。輸出列出 `percent_change` 的值是 `0000000000000000`，大小是 `0000000000000010`。這個 1,768 位元組的檔案裡，哪 16 個位元組是那個函式？清單裡還在偏移 `0x36` 處列出 `R_X86_64_PC32 .rodata+0x10`，而檔案中那個位置的四個位元組都是零。它們會變成什麼？為什麼表格從 `0x14` 開始，加數卻是 `0x10`？

rea 用 `inspect_binary_layout` 回答版面配置的問題，而這個工具只存在於 Linux x64，且要在 `REA_PWNTOOLS_PYTHON` 後面裝好 pwntools 4.15.0。在這台 Mac 上它不存在。`address_to_file_offset` 需要一個 Ghidra 工作階段，以及一份原始檔案位元組的完整複本，且 SHA-256 必須相符。`inspect_artifact` 依路徑與內容雜湊列出一個容器裝了什麼，卻從不打開目的檔內部的表。所以你自己寫這個讀取器：大約 950 行 Python，用 `struct.unpack`，沒有任何相依套件。測試會把每張表拿去跟事先擷取一次、存進 fixtures 的 `llvm-objdump` 文字輸出比對。

```figure
elf-byte-map
```

## 檔案就是指向其他表的表

System V gABI 第 4 章的 Figure 4-1 畫出同一個檔案的兩種視圖。連結視圖有一個 ELF 標頭、一個選用的程式標頭表、若干區段，以及一個必要的區段標頭表。執行視圖有一個 ELF 標頭、一個必要的程式標頭表、若干節區段，以及一個選用的區段標頭表。gABI 另外加了一句話，它主宰整個讀取器：「Only the ELF header has a fixed position in the file」（只有 ELF 標頭在檔案中有固定位置）。其他每個結構，都要靠另一個結構裡存放的偏移才找得到。

gABI 也固定了純量型別，並說明「ELF uses no bit-fields」（ELF 不使用位元欄位）。`Elf64_Addr` 與 `Elf64_Off` 是 8 個位元組，`Elf64_Half` 是 2，`Elf64_Word` 是 4，`Elf64_Xword` 是 8。x86-64 psABI 第 4.1.1 節要求 `ELFCLASS64`、`ELFDATA2LSB`、`e_machine` 為 `EM_X86_64`（62），以及 `e_flags` 為 0。小端序加上固定寬度，代表用帶 `<` 前綴的 `struct.unpack`，一次呼叫就能讀完每一筆紀錄。

`ledger-x86_64-O1.o` 的前 64 個位元組：

```text
00000000: 7f45 4c46 0201 0100 0000 0000 0000 0000  .ELF............
00000010: 0100 3e00 0100 0000 0000 0000 0000 0000  ..>.............
00000020: 0000 0000 0000 0000 2804 0000 0000 0000  ........(.......
00000030: 0000 0000 4000 0000 0000 4000 0b00 0100  ....@.....@.....
```

對照 gABI 的「ELF Header」頁面來讀。`e_ident` 是 16 個位元組：`7f 45 4c 46`（魔數）、class 2（64 位元）、data 1（小端序）、version 1、OS ABI 0（System V），然後是填充。

接著，`e_type` `0x0001` 是 `ET_REL`，一個可重定位的目的檔。`e_machine` `0x003e` 是 62，即 `EM_X86_64`。`e_entry` 是零，因為目的檔沒有進入點。`e_phoff` 是零，因為目的檔沒有程式標頭。`e_shoff` 是 `0x428`，也就是區段標頭表的檔案偏移。最後一列放的是 `e_ehsize` `0x40`、`e_phentsize` 0、`e_phnum` 0、`e_shentsize` `0x40`、`e_shnum` `0x0b`（11 個標頭），以及 `e_shstrndx` `0x0001`。

讀取器把那一列變成一次呼叫：

```python
fields = struct.unpack_from("<HHIQQQIHHHHHH", data, 16)
```

格式字串就是把 gABI 的圖由左往右讀：兩個半字、一個字、三個 8 位元組的值、一個字，以及六個半字。讀取器會拒絕魔數、class 或位元組順序不符的檔案，也會拒絕 `e_shentsize` 或 `e_phentsize` 不是 64 與 56 的值。寬度錯了，之後的每個偏移都會錯，所以這項檢查放在最上面。

## 區段標頭與兩個字串表

每個區段標頭都是一個 64 位元組的 `Elf64_Shdr`（gABI Figure 4-8）：`sh_name`、`sh_type`、`sh_flags`、`sh_addr`、`sh_offset`、`sh_size`、`sh_link`、`sh_info`、`sh_addralign` 與 `sh_entsize`。格式字串是 `<IIQQQQIIQQ`。`sh_name` 是一個偏移，指進索引為 `e_shstrndx` 的那個區段，名稱在第一個零位元組處結束。在這個目的檔裡，`e_shstrndx` 是 1，而 clang 把那個區段命名為 `.strtab`，所以一張表同時供應區段名稱與符號名稱。

讀取器印出 -O1 目的檔的 11 個標頭：

```text
Idx Name             Type         Flags   Offset     Size       Addr Link Info Align
  0                  NULL                    0x0      0x0        0x0    0    0     0
  1 .strtab          STRTAB                0x368     0xbe        0x0    0    0     1
  2 .text            PROGBITS     AX        0x40     0x9f        0x0    0    0    16
  3 .rela.text       RELA         I        0x2a8     0x48        0x0   10    2     8
  4 .rodata          PROGBITS     A         0xe0     0x50        0x0    0    0     8
  5 .rela.rodata     RELA         I        0x2f0     0x78        0x0   10    4     8
  6 .rodata.str1.1   PROGBITS     AMS      0x130      0xa        0x0    0    0     1
  7 .comment         PROGBITS     MS       0x13a     0x2f        0x0    0    0     1
  8 .note.GNU-stack  PROGBITS              0x169      0x0        0x0    0    0     1
  9 .llvm_addrsig    LLVM_ADDRSIG E        0x368      0x0        0x0   10    0     1
 10 .symtab          SYMTAB                0x170    0x138        0x0    1    9     8
```

索引 0 是保留的空標頭。`.text` 在檔案偏移 `0x40` 處放了 159 個位元組的程式碼，緊接在標頭之後，旗標是 `A`（在記憶體中配置）與 `X`（可執行）。`.rodata` 放了 80 個位元組的唯讀資料。`.rodata.str1.1` 放了五個標籤字串 `F\0D\0C\0B\0A\0`，共 10 個位元組，旗標是 `M`（可合併）與 `S`（字串）。

`.comment` 放的是 47 個位元組的編譯器戳記 `\0Apple clang version 17.0.0 (clang-1700.6.3.2)\0`。`.llvm_addrsig` 的型別是 `0x6fff4c03`，落在 gABI 保留給作業系統的 `SHT_LOOS` 到 `SHT_HIOS` 範圍內，名稱則由 LLVM 的 `ELF.h` 定義。它的旗標 `E` 是 `SHF_EXCLUDE`，所以連結器會把它丟掉。

`sh_link` 與 `sh_info` 這兩欄是表與表之間的指標。`.rela.text` 的 `sh_info` 是 2、`sh_link` 是 10：它修補第 2 個區段，並從第 10 個區段取得符號。`.symtab` 的 `sh_link` 是 1，即存放符號名稱的字串表；`sh_info` 是 9，即第一個非區域符號的索引。每一列的 `sh_addr` 都是零，因為目的檔還沒有位址。位址由連結器指派。

有兩條 gABI 規則讓讀取器能畫出檔案的完整地圖。區段「are contiguous and do not overlap」（是連續的且不會重疊），而一個檔案「may contain inactive space」（可能包含未使用的空間）。讀取器把每個結構依偏移排序，再把空洞補上：

```text
     0x0 +64    header   ELF header
    0x40 +159   section  .text
    0xdf +1     gap      inactive space
    0xe0 +80    section  .rodata
   0x130 +10    section  .rodata.str1.1
   0x13a +47    section  .comment
   0x169 +7     gap      inactive space
   0x170 +312   section  .symtab
   0x2a8 +72    section  .rela.text
   0x2f0 +120   section  .rela.rodata
   0x368 +190   section  .strtab
   0x426 +2     gap      inactive space
   0x428 +704   table    section header table
```

三個空隙合計 10 個位元組，每一個都是對齊造成的。`.rodata` 的 `sh_addralign` 是 8，所以它從 `0xe0` 而不是 `0xdf` 開始。`.symtab` 的對齊是 8，所以 `.comment` 之後有七個位元組沒有用到。區段標頭表本身也對齊到 8。

型別為 `SHT_NOBITS` 的區段完全不佔檔案位元組，所以地圖會跳過它們。這個目的檔裡沒有任何區段是這個型別。連結後程式裡的 `.bss` 就是，而在那裡相信 `sh_size` 的讀取器，會讀到檔案結尾之外。

## 符號：繫結、型別、區段、值、大小

一個 `Elf64_Sym` 是 24 個位元組（gABI Figure 4-18）：`st_name`、`st_info`、`st_other`、`st_shndx`、`st_value`、`st_size`，格式為 `<IBBHQQ`。`st_info` 打包了兩個欄位：高四位元是繫結，低四位元是型別。gABI 把繫結命名為 `STB_LOCAL` 0、`STB_GLOBAL` 1、`STB_WEAK` 2，型別命名為 `STT_NOTYPE` 0、`STT_OBJECT` 1、`STT_FUNC` 2、`STT_SECTION` 3、`STT_FILE` 4。`st_other` 的低兩位元存放可見性，這裡全部都是 `STV_DEFAULT` 0。

```text
Idx            Value   Size Bind   Type    Section          Name
  0              0x0      0 LOCAL  NOTYPE  *UND*
  1              0x0      0 LOCAL  FILE    *ABS*            ledger.c
  2              0x0     20 LOCAL  OBJECT  .rodata          labels.rel
  3              0x0      0 LOCAL  SECTION .rodata          .rodata
  4              0x2      2 LOCAL  OBJECT  .rodata.str1.1   .L.str.1
  5              0x4      2 LOCAL  OBJECT  .rodata.str1.1   .L.str.2
  6              0x6      2 LOCAL  OBJECT  .rodata.str1.1   .L.str.3
  7              0x8      2 LOCAL  OBJECT  .rodata.str1.1   .L.str.4
  8              0x0      0 LOCAL  SECTION .rodata.str1.1   .rodata.str1.1
  9              0x0     16 GLOBAL FUNC    .text            percent_change
 10             0x10     46 GLOBAL FUNC    .text            grade
 11             0x40     31 GLOBAL FUNC    .text            total
 12             0x60     63 GLOBAL FUNC    .text            grade_label
```

索引 0 是保留的未定義符號。`st_shndx` 指出定義該符號的區段，有三個保留值：`SHN_UNDEF` 0、檔名用的 `SHN_ABS` `0xfff1`，以及 `SHN_COMMON` `0xfff2`。區段符號的名稱是空的，所以 `llvm-objdump` 會改印區段本身的名稱，讀取器也一樣。gABI 規定「all symbols with STB_LOCAL binding precede the weak and global symbols」（所有 STB_LOCAL 繫結的符號都排在弱符號與全域符號之前），這條規則體現在前九列上，`.symtab` 也正因如此在 `sh_info` 記下 9。

在可重定位的目的檔裡，`st_value` 是符號所在區段內的偏移，因為 `sh_addr` 是零。所以一個函式的檔案偏移是 `sh_offset + st_value - sh_addr`，長度是 `st_size`：

```python
section = elf.sections[symbol.st_shndx]
file_offset = section.sh_offset + (symbol.st_value - section.sh_addr)
code = elf.data[file_offset : file_offset + symbol.st_size]
```

對 `percent_change` 來說那是 `0x40 + 0`，16 個位元組是 `85 ff 74 09 29 fe 6b c6 64 99 f7 ff c3 31 c0 c3`。大小和起點一樣重要。`grade` 結束於 `.text` 偏移 `0x3e`。後面跟著的兩個位元組 `66 90`，是編譯器加上的 `nop`，好讓 `total` 從 `0x40` 這個 16 位元組邊界開始。這兩個位元組不屬於任何符號。第 33 課把 `st_size` 當成反組譯器的停止條件，第 36 課則在比對重建結果之前把它們遮蔽掉。

## 重定位：那些零位元組的意義

一個 `Elf64_Rela` 是 24 個位元組（gABI Figure 4-23）：`r_offset`、`r_info`，以及有號的 `r_addend`，格式為 `<QQq`。gABI 用兩個巨集拆開 `r_info`：`ELF64_R_SYM(i)` 是 `i >> 32`，`ELF64_R_TYPE(i)` 是 `i & 0xffffffff`。在可重定位檔案裡，`r_offset` 是表的 `sh_info` 所指區段內的偏移。型別名稱與公式來自 x86-64 psABI 的 Table 4.9。其中 `S` 是符號值，`A` 是加數，`P` 是被修補的位置，`L` 是 PLT 項目。`R_X86_64_64` 是 `S + A`，`R_X86_64_PC32` 是 `S + A - P`，`R_X86_64_PLT32` 是 `L + A - P`。

-O1 目的檔有八筆紀錄：

```text
  .rela.text       0x36 R_X86_64_PC32          .rodata+0x10
  .rela.text       0x84 R_X86_64_PC32          .rodata+0x24
  .rela.text       0x93 R_X86_64_PC32          .rodata-0x4
  .rela.rodata      0x0 R_X86_64_PC32          .rodata.str1.1
  .rela.rodata      0x4 R_X86_64_PC32          .L.str.1+0x4
  .rela.rodata      0x8 R_X86_64_PC32          .L.str.2+0x8
  .rela.rodata      0xc R_X86_64_PC32          .L.str.3+0xc
  .rela.rodata     0x10 R_X86_64_PC32          .L.str.4+0x10
```

把第一筆拆開來看。偏移 `0x36` 落在 `grade` 裡面，`grade` 的範圍是 `0x10` 到 `0x3e`。位於 `0x33` 的指令是 `48 8d 0d 00 00 00 00`，一個對 RIP 相對位址做的 `lea`，它的四位元組位移量在 `0x36`。處理器會把位移量加上下一道指令的位址 `0x3a`。

編譯器希望結果是 `.rodata + 0x14`，那裡是一張五個項目的 32 位元值表 `1, 2, 3, 4, 4` 的開頭。所以存進去的值必須是 `(.rodata + 0x14) - 0x3a`。公式 `S + A - P` 在 `P = 0x36` 時得到 `.rodata + A - 0x36`。讓兩者相等，得到 `A = 0x14 - 4 = 0x10`。加數承載的是目標偏移，減去位移量到指令結尾之間的那四個位元組。

這張表就是 clang 在 -O1 下編譯 `grade` 裡那個 `switch` 的方式。程式碼用乘以 `0x66666667` 再做兩次位移來算出 `score / 10`，減 6，跟 4 比較，然後用結果索引這張表。-O1 的 ELF 目的檔沒有為這張表留下符號。參照的方式是區段符號 `.rodata` 加上一個加數，只有同一份原始碼的 arm64 版本把它命名為 `l_switch.table.grade`。第二筆紀錄在 `grade_label` 裡的 `0x84`，指向 `.rodata + 0x28` 處第二張 8 位元組值的表。第三筆在 `0x93`，指向 `.rodata + 0x0`，也就是 `labels.rel` 的開頭。

五筆 `.rela.rodata` 紀錄填滿 `labels.rel`。每個項目位於偏移 `4i`，並得到加數 `4i`，所以 `S + A - P` 化簡成字串的位址減去表的基底。`grade_label` 用 `movslq` 讀出一個項目，再把表的基底加回去，就拿到指標。第一筆紀錄指向區段符號 `.rodata.str1.1`、加數為 0，因為字串 `F` 是那個區段的第一個位元組。其他幾筆指向 `.L.str.1` 到 `.L.str.4`，也就是編譯器為 `D`、`C`、`B`、`A` 取的區域標籤。

同一份原始碼在三個最佳化等級下，會編譯出三種不同的表。讀取器不需要反組譯器就能顯示其中的差異：

| 建置 | `labels` 放在哪裡 | `grade` 如何選擇 | `grade_label` 如何呼叫到 `grade` |
|---|---|---|---|
| -O0 | `.data`，五個 8 位元組指標，五筆 `R_X86_64_64` 紀錄 | `.rodata` 裡的一張跳躍表：五筆指回 `.text` 的 `R_X86_64_PC32` 紀錄 | 一次帶有 `R_X86_64_PLT32 grade-0x4` 的呼叫 |
| -O1 | `.rodata` 裡的 `labels.rel`，五個 32 位元相對項目 | `.rodata+0x14` 的一張值表，一筆 `R_X86_64_PC32` | 被內聯，沒有呼叫 |
| -O2 | 同 -O1 | 同 -O1 | 被內聯，`total` 長到 140 個位元組 |

在 -O0 下，`switch` 是一張真正的跳躍表，五個項目指回 `.text` 的 `+0x91`、`+0x8c`、`+0x87`、`+0x82` 與 `+0x86`。對 `grade` 的呼叫帶著同樣的 `-0x4` 加數，理由和 `lea` 相同。在 -O1 下，最佳化器看出每個 case 都回傳常數，就把跳躍換成一張結果表。第 33 課會解碼這兩種形狀。

## 程式標頭：載入器的視角

可重定位的目的檔沒有程式標頭，所以 `e_phnum` 是 0。可執行檔或共享目的檔則有，而且載入器除此之外什麼都不讀。一個 `Elf64_Phdr` 是 56 個位元組（gABI Figure 5-1）：`p_type`、`p_flags`、`p_offset`、`p_vaddr`、`p_paddr`、`p_filesz`、`p_memsz`、`p_align`，格式為 `<IIQQQQQQ`。gABI 為 `PT_LOAD` 項目定了三條規則：它們依 `p_vaddr` 遞增排列；`p_memsz` 大於 `p_filesz` 代表要補零；`p_vaddr` 與 `p_offset` 對 `p_align` 同餘。

本系列的每個目標都是你自己建置的程式，而這台 Mac 上沒有任何連結器能從 `ledger.o` 產生 Linux 可執行檔。所以 fixture `tiny-x86_64` 來自 `code/fixtures/build_tiny_elf.py`，它用 `struct.pack` 寫出 736 個位元組。檔案裡有一個 ELF 標頭、兩個程式標頭、一個 36 位元組的 `_start`、一個 3 位元組的 `.rodata`、一張符號表，以及六個區段標頭。`_start` 把 `ok\n` 寫到檔案描述符 1，並以狀態碼 42 結束。在 Linux x86-64 上它能執行。在這裡，它是程式標頭這條路徑的 fixture。

```text
Program headers:
  PT_LOAD          r-x offset=0x0 vaddr=0x400000 filesz=0x2e0 memsz=0x2e0 align=0x1000
  PT_GNU_STACK     rw- offset=0x0 vaddr=0x0 filesz=0x0 memsz=0x0 align=0x10

entry 0x4000b0 is file offset 0xb0 through PT_LOAD
```

唯一的 `PT_LOAD` 把整個 736 位元組的檔案對應到 `0x400000`。讀取器把位址對應到檔案偏移的方式，是找出包含該位址的 `PT_LOAD`，然後計算 `p_offset + (address - p_vaddr)`。對進入點來說，那是 `0 + (0x4000b0 - 0x400000) = 0xb0`，也就是 `.text` 的開頭。

這就是 rea 的 `address_to_file_offset` 背後的計算。對 Ghidra 目標，那個工具回傳 `{address, file_offset}`。Hopper 提供者還會回傳 `provider_file_offset` 與 `image_base_file_offset`。這個工具需要一份完整的檔案原始複本，而且那份複本的 SHA-256 必須與目標相符。rea 的 `inspect_binary_layout` 文件多了一句值得記住的話：「A linked address is not a runtime address」（連結時的位址不是執行時的位址）。位置無關的可執行檔會載入到核心選定的基底位址，而檔案偏移是唯一穩定的座標。

程式標頭也解釋了為什麼去除符號的可執行檔照樣能跑。連結器可以把區段標頭表整個移除，`e_shoff` 變成零。走訪區段的工具這時什麼都看不到。載入器則從來沒看過它們。

## 同樣的概念在 Mach-O 裡

Apple 沒有發布 Mach-O 的文字規格。XNU 原始碼裡的標頭檔就是規格：`EXTERNAL_HEADERS/mach-o/loader.h`、`nlist.h` 與 `reloc.h`。fixture `ledger-arm64-O1.o` 是同一份 `ledger.c`，用 `clang -target arm64-apple-macos -O1 -fno-asynchronous-unwind-tables -c` 建置而成。

一個 `mach_header_64` 是 32 個位元組：`magic`、`cputype`、`cpusubtype`、`filetype`、`ncmds`、`sizeofcmds`、`flags`、`reserved`。魔數是 `0xfeedfacf`，即 `MH_MAGIC_64`。`cputype` 是 `0x0100000c`，即 `CPU_TYPE_ARM64`。`filetype` 是 1，即 `MH_OBJECT`。`ncmds` 是 5，`sizeofcmds` 是 616：載入命令佔據標頭之後的 616 個位元組，每一個都以 `{cmd, cmdsize}` 開頭。旗標 `0x2000` 是 `MH_SUBSECTIONS_VIA_SYMBOLS`。

```text
Load commands:
  0 LC_SEGMENT_64                cmdsize=472 at 0x20
  1 LC_BUILD_VERSION             cmdsize=24 at 0x1f8
  2 LC_LINKER_OPTIMIZATION_HINT  cmdsize=16 at 0x210
  3 LC_SYMTAB                    cmdsize=24 at 0x220
  4 LC_DYSYMTAB                  cmdsize=80 at 0x238
```

`LC_SEGMENT_64`（0x19）是 Mach-O 對 ELF 那兩張表的共同答案。它的 `segment_command_64` 有 `segname`、`vmaddr`、`vmsize`、`fileoff`、`filesize`、`maxprot`、`initprot`、`nsects` 與 `flags`。接著，在同一個命令裡跟著 `nsects` 筆型別為 `section_64` 的紀錄，每筆 80 個位元組。`loader.h` 對 `MH_OBJECT` 的註解說，區段放在「in one unnamed segment with no segment padding」（一個沒有名稱、也沒有節區段填充的節區段裡）。fixture 正好顯示了這一點：一個名稱為空的節區段，`fileoff` 648、`filesize` 456，以及五個區段。

```text
  Idx Section                    Addr   Size Offset Reloff Nreloc Type
    1 __TEXT,__text               0x0   0xd0    648   1104      6 S_REGULAR
    2 __DATA,__const             0xd0   0x28    856   1152      5 S_REGULAR
    3 __TEXT,__cstring           0xf8    0xa    896      0      0 S_CSTRING_LITERALS
    4 __TEXT,__const            0x108   0x40    912      0      0 S_REGULAR
    5 __LD,__compact_unwind     0x148   0x80    976   1192      4 S_REGULAR
```

每個區段都在 `segname` 裡指出它的上層節區段，所以兩個都叫 `__const` 的區段是不同的：一個是 `__DATA,__const`，另一個是 `__TEXT,__const`。重定位是透過 `reloff` 與 `nreloc` 依區段記錄的，而 ELF 則是每個目標區段各有一個獨立的 `.rela.X` 區段。

每個 `relocation_info` 是 8 個位元組。先是一個有號的 `r_address`。接著是一個 32 位元欄位，依序打包了 `r_symbolnum`（24 位元）、`r_pcrel`（1）、`r_length`（2）、`r_extern`（1）與 `r_type`（4）。`__text` 的六筆紀錄是三對 `ARM64_RELOC_PAGE21` 與 `ARM64_RELOC_PAGEOFF12`，每個表格參照一對。arm64 的一組 `adrp` 加 `add`，做的事等於 x86-64 的一個 `lea`，所以每個參照都需要兩筆紀錄。`__DATA,__const` 的五筆紀錄是 `r_length` 為 3 的 `ARM64_RELOC_UNSIGNED`，所以每一筆修補一個 8 位元組的絕對指標。

在 -O1 下，arm64 版本把 `labels` 保留為一般指標，而 x86-64 版本則把它做成相對表。

`LC_SYMTAB`（0x2）存放 `symoff` 1240、`nsyms` 17、`stroff` 1512、`strsize` 176，而 1512 加 176 等於 1688，正是檔案大小。每個 `nlist_64` 是 16 個位元組：`n_strx`、`n_type`、`n_sect`、`n_desc`、`n_value`。`n_type` 是一個位元欄位。`N_TYPE`（遮罩 `0x0e`）等於 `N_SECT`（`0xe`）代表該符號定義在序號（從 1 起算）為 `n_sect` 的區段裡。`N_EXT`（`0x01`）標示外部符號。

`nlist_64` 沒有大小欄位。為了取得 `_percent_change` 的 24 個位元組，讀取器取同一區段中下一個符號的位址，也就是位於 `0x18` 的 `_grade`。這裡的 C 符號帶有前導的 `_`，所以函式叫 `_percent_change`。

`LC_DYSYMTAB`（0xb）記錄了和 ELF `sh_info` 相同的「區域符號在前」規則：`ilocalsym` 0、`nlocalsym` 13、`iextdefsym` 13、`nextdefsym` 4。`LC_BUILD_VERSION`（0x32）記錄 `platform` 1（macOS）、`minos` 26.0 與 `sdk` 26.2，以打包成 `XXXX.YY.ZZ` 的整數表示。正是這個命令，讓 arm64 fixture 以位元組的形式提交進儲存庫。在另一台 SDK 不同的 Mac 上建置，會產生不同的檔案。

讀取器的 `compare_formats` 把兩個檔案並排比較：

| 概念 | ELF，`ledger-x86_64-O1.o` | Mach-O，`ledger-arm64-O1.o` |
|---|---|---|
| 檔案識別 | `e_ident` `7f 45 4c 46`，class 64，data LSB | `magic` `0xfeedfacf` |
| 機器 | `e_machine` 62，`EM_X86_64` | `cputype` `0x100000c`，`CPU_TYPE_ARM64` |
| 檔案種類 | `e_type` 1，`ET_REL` | `filetype` 1，`MH_OBJECT` |
| 表在哪裡 | `e_shoff` `0x428`，11 個區段標頭 | 5 個載入命令，位於標頭之後的 616 個位元組 |
| 程式碼 | `.text` 位於 `0x40`，大小 `0x9f`，旗標 `AX` | `__TEXT,__text` 位於 648，大小 `0xd0`，在未命名的節區段裡 |
| 符號名稱 | `.symtab`（第 10 個區段），名稱透過 `sh_link` 1 放在 `.strtab` | `LC_SYMTAB` `symoff` 1240，`nsyms` 17，名稱位於 `stroff` 1512 |
| 符號大小 | `st_size`：`percent_change` 是 16 個位元組 | 沒有欄位：下一個符號減去這一個，24 個位元組 |
| 重定位 | `.rela.text`，3 筆紀錄，`R_X86_64_PC32` | `__text` `reloff` 1104，6 筆紀錄，`PAGE21` 與 `PAGEOFF12` |
| 函式位元組 | `percent_change`：位於 `0x40` 的 16 個位元組 | `_percent_change`：位於 `0x288` 的 24 個位元組 |

rea 透過 `inspect_macho` 讀取 Mach-O，它經由 `xcrun` 執行 `otool -h -l`、`nm -gjU`、`dyld_info -imports -exports` 與 `dwarfdump --uuid`。你的讀取器一個都不需要，而且它讀的正是 `otool -l` 印出的那些 `symoff` 與 `stroff`。rea 的 `open_binary` 工具從魔數位元組辨識 ELF、MZ、PE，以及單一架構或通用（universal）的 Mach-O。它還會自己讀取偏移 18 處的 `e_machine`。那就是你在這裡做出來的東西的前 20 個位元組。對於沒有標頭的檔案，你要提供 `format: raw-binary`、架構與進入位址。Ghidra 提供者會拒絕通用二進位檔，並要求提供拆分出來的單一架構切片。你的讀取器看到 `0xcafebabe` 時也一樣。

## 動手實作

執行只用標準函式庫的讀取器：

```bash
cd phases/13-tools-and-protocols/32-program-anatomy-elf-from-scratch
python3 code/main.py
npx tsx code/main.ts
```

這個示範會讀取 `ledger-x86_64-O1.o`，印出它的標頭、區段、符號、重定位與檔案偏移地圖。接著印出四個函式的位元組字串，讀取 `ledger-arm64-O1.o`，並印出比較表。最後印出 `tiny-x86_64` 的程式標頭。預期的輸出行：

```text
percent_change: 16 bytes at file offset 0x40: 85 ff 74 09 29 fe 6b c6 64 99 f7 ff c3 31 c0 c3
grade: 46 bytes at file offset 0x50: 48 63 c7 48 69 c0 67 66 66 66 ...
entry 0x4000b0 is file offset 0xb0 through PT_LOAD
```

傳入一個路徑就只讀那一個檔案：`python3 code/main.py code/fixtures/ledger-x86_64-O0.o`。讀取器從前四個位元組判斷是 ELF 還是 Mach-O。

依照這個順序閱讀 `code/main.py`：

1. `ElfFile._read_header()` 檢查魔數、class、位元組順序與項目大小，然後解開標頭。
2. `ElfFile._read_sections()` 與 `read_cstring()` 讀取區段標頭表，並透過 `e_shstrndx` 解析名稱。
3. `ElfFile._read_symbols()` 拆開 `st_info`，透過 `sh_link` 解析名稱，並讓保留的區段索引保持可讀。
4. `ElfFile._read_relocations()` 走訪每個 `SHT_RELA` 區段，拆開 `r_info`，並依 Table 4.9 為型別命名。
5. `ElfFile.function_span()` 與 `function_bytes()` 把一個符號轉成檔案範圍，以及其中的位元組。
6. `ElfFile.file_offset_map()` 把每個結構依偏移排序，並補上未使用的空間。
7. `ElfFile._read_program_headers()` 與 `address_to_file_offset()` 處理可執行檔。
8. `MachOFile` 讀取標頭、載入命令、`LC_SEGMENT_64` 及其區段、`LC_SYMTAB`、`LC_BUILD_VERSION`，以及依區段記錄的重定位。
9. `compare_formats()` 用從各檔案讀出的值，在兩個檔案中為同一個概念命名。

## 框架應用

在把本課的 `code` 目錄加進 `sys.path` 之後，從後續課程用 `from main import ElfFile` 匯入讀取器。第 33 課向它要 `function_bytes` 與 `relocations_for(".text")`。第 35 課把它的輸出記錄為觀察到的證據。第 36 課向它要那些在位元組比對前需要遮蔽的重定位偏移。

用同樣的 `clang -target x86_64-unknown-linux-gnu -c` 命令把你自己的 C 編譯成目的檔，再對它執行讀取器。只有在 x86-64 psABI Table 4.9 列出某個重定位名稱時，才加入那個名稱。只有在 gABI 或產生該檔案的工具鏈有文件說明時，才加入一種區段型別。當讀取器遇到一個它叫不出名字的值，它會以十六進位印出數字，而不是用猜的。

## 互動實驗

### 實驗 A：手動讀標頭

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/32-program-anatomy-elf-from-scratch/code
python3 -q
```

執行：

```python
import struct
from main import ElfFile, FIXTURES
data = (FIXTURES / "ledger-x86_64-O1.o").read_bytes()
data[:4], data[4], data[5]
struct.unpack_from("<HHIQQQIHHHHHH", data, 16)
elf = ElfFile(data)
elf.header.e_shoff, elf.header.e_shnum, elf.sections[elf.header.e_shstrndx].name
```

這個 tuple 顯示 `e_type` 為 1、`e_machine` 為 62，以及 `e_shoff` 為 1064，也就是 `0x428`。最後一行顯示第 1 個區段 `.strtab` 存放區段名稱。

### 實驗 B：switch 背後的值表

```python
rodata = elf.section_bytes(elf.section(".rodata"))
[int.from_bytes(rodata[i : i + 4], "little") for i in range(0x14, 0x28, 4)]
[int.from_bytes(rodata[i : i + 8], "little") for i in range(0x28, 0x50, 8)]
[r for r in elf.relocations_for(".text") if r.symbol == ".rodata"]
```

兩張表讀出來都是 `1, 2, 3, 4, 4`。拿它們對照 `ledger.c`：`grade(65)` 計算 `65 / 10 - 6 = 0`，讀取第 0 個項目，也就是 1，即 `case 6` 的值。`grade(100)` 讀取第 4 個項目，也就是 4，即 `case 10` 與 `case 9` 共用的值。

### 實驗 C：同一份原始碼的三種建置

```python
for level in ("O0", "O1", "O2"):
    obj = ElfFile.from_path(FIXTURES / f"ledger-x86_64-{level}.o")
    print(level, [s.name for s in obj.sections if s.name in (".data", ".rodata")])
    print(level, sorted({r.type_name for r in obj.relocations}))
    print(level, {s.name: s.st_size for s in obj.symbols if s.type == "FUNC"})
```

-O0 目的檔有一個 `.data` 區段與三種重定位型別。-O1 與 -O2 目的檔沒有 `.data`，只有一種型別。`total` 在 -O0 是 66 個位元組，-O1 是 31，-O2 是 140。

### 實驗 D：Mach-O 裡的同一個函式

```python
from main import MachOFile
macho = MachOFile.from_path(FIXTURES / "ledger-arm64-O1.o")
[(c.name, c.cmdsize) for c in macho.load_commands]
macho.function_span("_percent_change")
macho.function_bytes("_percent_change")[:4].hex()
```

範圍是位於檔案偏移 648 的 24 個位元組。前四個位元組是 `a0000034`，即指令 `0x340000a0` 的小端序形式，`llvm-objdump -d` 把它印成 `cbz w0, 0x14`。那就是 `before == 0` 的防護判斷，和 x86-64 版本編碼成 `85 ff 74 09` 的是同一個測試。

## 練習實驗

把讀取器延伸到連結後的程式。在一台 Linux x86-64 機器上，建置 `clang -O1 -shared -fPIC code/fixtures/ledger.c -o libledger.so`，以及加上你自己寫的 `main` 的 `clang -O1 code/fixtures/ledger.c -o ledger_main`，然後對兩者執行讀取器。

要求：

- 用同樣的 `Elf64_Sym` 版面讀取 `.dynsym`，因為 `SHT_DYNSYM` 是 11，而紀錄格式沒有變。
- 把 `.dynamic` 讀成由 `d_tag` 與 `d_val` 組成的 `Elf64_Dyn` 紀錄，並依 gABI 的「Dynamic Section」頁面為 `DT_NEEDED`、`DT_STRTAB`、`DT_SYMTAB`、`DT_RELA` 與 `DT_JMPREL` 命名。
- 把 `st_shndx` 為 `SHN_UNDEF` 的未定義符號列為匯入項，並把 `.rela.plt` 中的 `R_X86_64_JUMP_SLOT` 紀錄列為呼叫到它們的呼叫點。
- 依照 gABI「an object file segment contains one or more sections」（目的檔的一個節區段包含一個或多個區段）這條規則，把每個 `PT_LOAD` 節區段對應到它所包含的區段。
- 用 `address_to_file_offset` 證明：共享目的檔中每個已定義函式的位元組，都正是 `function_bytes` 回傳的那些位元組。
- 把兩個檔案的 `llvm-objdump -h -t -r -p` 與 `llvm-objdump -T` 文字輸出擷取進 `code/fixtures/`，並在測試中拿讀取器跟它們比對。

成功的意思是：匯入清單、節區段對應，以及每個函式範圍，都與擷取下來的工具輸出一致，而且測試期間不執行任何工具。

## 評分實驗

關於本課 fixtures 的五個問題。用你寫好的程式碼找出每個答案，然後寫進 `code/lab_answers.json`。數字寫成數字，或寫成像 `"0x40"` 這樣的十六進位字串；清單寫成 JSON 清單。

1. `t1`：ledger-x86_64-O1.o 的 e_shoff，寫成數字。
2. `t2`：ledger-x86_64-O1.o 中 percent_change 的 st_size。
3. `t3`：ledger-x86_64-O1.o 中 .text 的檔案偏移，寫成十六進位。
4. `t4`：ledger-x86_64-O0.o 中的重定位型別名稱，排序後寫成清單。
5. `t5`：ledger-x86_64-O1.o 中 .rodata+0x14 處的五個 int 值，寫成清單。

檢查你的答案：

```bash
cd phases/13-tools-and-protocols/32-program-anatomy-elf-from-scratch
python3 code/lab.py
npx tsx code/lab.ts
```

檢查器會在已提交的 fixtures 上用 `code/main.py` 算出每個預期值。它為每個任務印出 `PASS`、`FAIL` 或 `TODO`，再加上一個分數，只有五題全部通過時才以 0 結束。`python3 code/lab.py my-answers.json` 會檢查另一個檔案。`code/tests/test_lab.py` 證明檢查器會接受正確答案、拒絕錯誤答案。

### 看它實際運作

[Inside a Decompiler](https://aiengineeringfromscratch.com/inside-a-decompiler) 這台機器把本課當成它的前兩個站點來執行。捲盤讀取存放 `percent_change` 的目的檔標頭，櫃子則打開 `.text` 並讀出符號。把 Symbols 關掉，就能看出哪些事實是符號表帶來的。

## 課程產物

本課產出 `outputs/skill-program-anatomy-elf-from-scratch.md`。可以搭配 Claude、Cursor、Codex、OpenClaw、Hermes，或任何讀取 SKILL.md 的代理使用。這個技能把使用者自己建置的目的檔或可執行檔，轉成一份版面配置報告。報告列出每個結構、符號與重定位的檔案範圍，並與擷取下來的工具輸出核對過。

## 驗證成果

執行示範與確定性的測試套件：

```bash
cd phases/13-tools-and-protocols/32-program-anatomy-elf-from-scratch
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

這個套件證明：

- 三個 x86-64 目的檔與那個小型可執行檔的每個區段索引、名稱、大小、位址與種類，都與擷取下來的 `llvm-objdump -h` 文字相符
- 每個符號的值、繫結、型別、區段、大小與名稱，都與擷取下來的 `llvm-objdump -t` 文字相符
- 每筆重定位的偏移、型別名稱、符號與加數，都與擷取下來的 `llvm-objdump -r` 文字相符，包括 -O0 的 `R_X86_64_PLT32` 與 `R_X86_64_64`
- `tiny-x86_64` 的兩個程式標頭都與擷取下來的 `llvm-objdump -p` 文字相符，而目的檔沒有程式標頭
- `percent_change` 是位於檔案偏移 `0x40`、內容符合預期的 16 個位元組，而且每個函式都位於 `.text` 之內
- 檔案偏移地圖對每個 fixture 的每個位元組都恰好涵蓋一次，-O1 目的檔的三個對齊空隙也都在該在的位置
- `tiny-x86_64` 的進入點透過 `PT_LOAD` 對應到檔案偏移 `0xb0`，而可重定位的目的檔會拒絕位址對應
- Mach-O 的標頭、每個載入命令、節區段、五個區段、`LC_SYMTAB` 與 `LC_BUILD_VERSION`，都與擷取下來的 `--private-headers` 文字相符
- Mach-O 的符號與 15 筆重定位都與擷取下來的 `llvm-objdump` 文字相符，而 `_percent_change` 是位於偏移 648 的 24 個位元組
- 錯誤的魔數、32 位元的 class、大端序的檔案、被截斷的表、通用二進位檔，以及一個 C 原始碼檔，全都會引發 `FormatError`
- `build_tiny_elf.py` 能一個位元組不差地重現已提交的 `tiny-x86_64`
- 圖示模組 `site/figures-re-32.js` 帶有 `ledger-x86_64-O1.o` 的確切位元組

## 生產環境的失敗模式

| 失敗 | 粗淺的解讀會報告什麼 | 讀取器必須證明什麼 |
|---|---|---|
| 把 `st_value` 當成檔案偏移 | 「`percent_change` 位於 0」 | 偏移是 `sh_offset + st_value - sh_addr`，這裡是 `0x40` |
| 把填充算成程式碼 | 「`grade` 是 48 個位元組」 | `st_size` 是 46，後面的 `66 90` 不屬於任何符號 |
| 從錯誤的表讀取區段名稱 | 亂碼名稱或例外 | `e_shstrndx` 指出那張表，這裡是第 1 個區段 |
| 對 `SHT_NOBITS` 相信 `sh_size` | 讀到檔案結尾之外 | `.bss` 沒有檔案位元組，地圖會跳過它 |
| 把零位元組讀成運算元 | 「`lea 0(%rip)`」 | 位於 `0x36` 的 `.rela.text` 紀錄指向 `.rodata+0x10` |
| 把加數讀成目標偏移 | 「表從 `0x10` 開始」 | 以指令結尾計算 `S + A - P` 得到 `0x14` |
| 在去除符號的可執行檔上走訪區段 | 「這個檔案沒有程式碼」 | `PT_LOAD` 對應了載入器用到的每個位址 |
| 把連結時的位址當成執行時的位址 | 在隨機基底下得到錯誤的偏移 | 從 `PT_LOAD` 算出的檔案偏移才是穩定的座標 |
| 只用 `sectname` 查找 Mach-O 區段 | 兩個 `__const` 區段被合併成一個 | `segname,sectname` 才是名稱 |
| 預期 `nlist_64` 裡有大小欄位 | 例外或零個位元組 | 同一區段的下一個符號就是函式的結尾 |
| 把通用二進位檔當成單一 Mach-O 讀取 | 「魔數 `0xcafebabe` 不認識」 | 拒絕它，並要求拆分出的單一架構切片 |
| 在另一台 Mac 上重建 arm64 目的檔 | 「fixture 變了」 | `LC_BUILD_VERSION` 記錄了 SDK，所以已提交的位元組才是 fixture |

## 維運準則

讀你能信任的標頭，順著它存放的偏移走，並用定義每個欄位的規格為它命名。把你拿來比對的工具輸出提交成 fixture，這樣比對時就不需要那個工具。當某個值在規格裡沒有名稱，就印出數字。你能一個位元組一個位元組核對的讀取器，才是後面每一課的基礎。

## 延伸閱讀

- [System V gABI, chapter 4: Object Files](https://www.sco.com/developers/gabi/latest/ch4.intro.html)，以及 [ELF Header](https://www.sco.com/developers/gabi/latest/ch4.eheader.html)、[Sections](https://www.sco.com/developers/gabi/latest/ch4.sheader.html)、[Symbol Table](https://www.sco.com/developers/gabi/latest/ch4.symtab.html) 與 [Relocation](https://www.sco.com/developers/gabi/latest/ch4.reloc.html) 頁面
- [System V gABI, chapter 5: Program Header](https://www.sco.com/developers/gabi/latest/ch5.pheader.html) 與 [Dynamic Linking](https://www.sco.com/developers/gabi/latest/ch5.dynamic.html)
- [System V ABI, AMD64 Architecture Processor Supplement](https://gitlab.com/x86-psABIs/x86-64-ABI)，Table 4.9 Relocation Types
- [Apple XNU `loader.h`](https://github.com/apple-oss-distributions/xnu/blob/main/EXTERNAL_HEADERS/mach-o/loader.h)、[`nlist.h`](https://github.com/apple-oss-distributions/xnu/blob/main/EXTERNAL_HEADERS/mach-o/nlist.h) 與 [`reloc.h`](https://github.com/apple-oss-distributions/xnu/blob/main/EXTERNAL_HEADERS/mach-o/reloc.h)
- [17 U.S.C. 1201](https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title17-section1201&num=0&edition=prelim) 與 [Directive 2009/24/EC](https://eur-lex.europa.eu/eli/dir/2009/24/oj/eng)
- [Sega v. Accolade, 977 F.2d 1510](https://law.resource.org/pub/us/case/reporter/F2/977/977.F2d.1510.92-15655.html) 與 [Sony v. Connectix, 203 F.3d 596](https://law.resource.org/pub/us/case/reporter/F3/203/203.F3d.596.99-15852.html)
- [rea 6.5.0 `docs/binary-diagnostics.md`](https://github.com/morluto/rea/blob/rea-agents-6.5.0/docs/binary-diagnostics.md) 與 [`docs/ghidra-provider.md`](https://github.com/morluto/rea/blob/rea-agents-6.5.0/docs/ghidra-provider.md)
