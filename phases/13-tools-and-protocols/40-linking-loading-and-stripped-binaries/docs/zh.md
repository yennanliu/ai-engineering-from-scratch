# 連結、載入與去除符號的二進位檔：PLT、GOT、匯入、修補與函式辨識

> 一個連結好的程式會呼叫它本身不包含的函式。這一課閱讀連結編輯器為這些呼叫在三種格式裡寫下的表格，沿著一次呼叫追到載入器填入的槽位，並在名稱消失之後找出一個建置裡的函式。

**類型：** 實作
**程式語言：** Python, TypeScript, C, x86-64 and arm64 assembly
**先修單元：** 階段 13 · 32（從零打造 ELF）、33（反組譯與控制流程）、38（呼叫慣例）
**時間：** 約 160 分鐘

## 學習目標

- 從一筆重定位紀錄與符號表，判斷連結編輯器會怎麼處理它：一個固定的距離、一個帶 GOT 槽位的 PLT 項目，或一筆動態重定位。
- 閱讀位置無關（position-independent）ELF 可執行檔的動態區段、PLT 與 GOT，並用 psABI 的公式沿著一次呼叫穿過它們。
- 閱讀一個 COFF 目的檔（20 位元組的檔案標頭、40 位元組的區段項目、18 位元組的符號、10 位元組的重定位），以及一個 PE32+ 映像的匯入、匯出與基底重定位目錄。
- 逐字組解碼一條 Mach-O 鏈式修補（chained fixup）鏈，並把每個字組都拿來跟 `dyld_info` 比對。
- 說明 `strip` 在每種格式中移除了什麼、留下了什麼，並執行去除符號後的程式，證明它仍然能運作。
- 用 `LC_FUNCTION_STARTS`、序言掃描與呼叫目標，還原一個去除符號的 arm64 建置的函式起點；拿未去除符號的雙胞胎版本的符號表為每種方法評分；再用一個 FLIRT 形狀的簽章為函式命名。

## 問題所在

你把 `main.c` 連結到 `libledger.dylib`，然後問一個代理：`main` 在 `0x1000005a0` 呼叫的是哪個函式。代理反組譯那條指令，讀到 `bl 0x100000694`。那個位址存放著十二個位元組：`adrp x16`、`ldr x16, [x16, #0x38]`、`br x16`。代理沿著那次載入追到 `0x100004038`，讀到八個位元組 `00 00 00 00 00 00 10 80`，然後回報說這是一次透過損壞指標、跳進核心空間的呼叫。

接著你把同一個程式的靜態建置去除符號，問它有幾個函式。代理執行 `nm`，看到一個名稱 `__mh_execute_header`，就回答一個。

兩個答案都把檔案當成正在執行的行程來讀。`0x100004038` 上的字組是一個鏈式修補。第 63 位元表示綁定（bind），有十二個位元表示下一個修補在哪裡，低位元則表示要綁定哪一個匯入。dyld 會在 `main` 執行之前，把這個字組換成 `_puts` 的位址。去除符號的檔案失去了它的符號表，卻保留了 `LC_FUNCTION_STARTS`，它用九個位元組列出全部五個函式起點。

這一課用標準函式庫的 Python 做出五個讀取器。一個用於我們自己目的檔的 COFF 讀取器，以及一個讀取匯入、匯出與基底重定位目錄的 PE32+ 讀取器。一個 Mach-O 讀取器，讀取載入命令、樁（stub）、間接符號表、鏈式修補鏈與匯出字典樹（exports trie），並逐字組對照 `dyld_info` 檢查。一個 ELF 讀取器，讀取動態區段、PLT 與 GOT，外加一個規劃器，說明把我們的目的檔做 PIE 連結會產生什麼。一個針對去除符號建置的函式尋找器，有四種方法，每種都有分數。還有一個 FLIRT 形狀的簽章建構器，把重定位位元組設為萬用字元，並對尾端計算 CRC16。

這台機器上只有 Mach-O 能連結。arm64 可執行檔與 dylib 都經過連結、去除符號並實際執行。ELF 與 COFF 目的檔是在這裡用 `clang -target` 編譯的，但沒有安裝 ELF 或 PE 的連結編輯器，所以這兩種格式的兩個已連結映像，是由測試資料資料夾裡的兩支 Python 腳本依照規格逐位元組寫出來的。`llvm-objdump` 能讀它們，函式庫探測程式也能。它們沒有被執行過，文中在關鍵處都會註明。

```figure
re-40-call-through-three-formats
```

## 連結編輯器如何處理一筆重定位

第 32 課讀過重定位紀錄，第 33 課把 `S + A - P` 套用到一條 `lea` 上。一筆紀錄指出一個位置 `P`、一個類型、一個符號 `S` 與一個加數 `A`。x86-64 psABI 的表 4.9 為每種類型給一條公式，其中 `L` 是該符號 PLT 項目的位置，`G` 是它的 GOT 偏移，`GOT` 是 GOT 的位址，`B` 是映像的載入基底。三種結果就涵蓋了我們的目的檔。

連結編輯器把值寫進欄位，這筆紀錄就消失了。針對輸入中有定義的符號的 `R_X86_64_PC32` 屬於這種情況。同一個映像裡兩個位元組之間的距離永遠不會變，不論載入位址是多少。

連結編輯器建立一個 PLT 項目與一個 GOT 槽位。針對未定義函式的 `R_X86_64_PLT32` 屬於這種情況。呼叫拿到的是 `L + A - P`，也就是到該項目的距離。項目再透過槽位跳躍。`.rela.plt` 裡的一筆 `R_X86_64_JUMP_SLOT` 紀錄告訴動態連結器去填這個槽位。

連結編輯器為載入器保留一筆重定位。`R_X86_64_64` 是一個八位元組的絕對位址，而位置無關的可執行檔在載入之前不知道自己的位址。這筆紀錄會變成 `.rela.dyn` 裡公式為 `B + A` 的 `R_X86_64_RELATIVE`。

`main-x86_64-O1.o` 有 18 筆紀錄：14 筆在 `.text`，2 筆在 `.data.rel.ro`，2 筆在 `.rodata`。`code/main.py` 裡的 `plan_dynamic_link()` 把這三條規則套用到它們以及 `ledger-x86_64-O1.o` 上：

| 紀錄 | 數量 | 決策 | 原因 |
|---|---|---|---|
| 指向 `.rodata`、`.L.str`、`fns`、`.rodata` 裡那張表的 `R_X86_64_PC32` | 16 | 就地寫入 | 符號在輸入中有定義 |
| 指向 `percent_change`、`grade`、`total`、`grade_label` 的 `R_X86_64_PLT32` | 4 | 直接呼叫，不經 PLT | 定義在 `ledger-x86_64-O1.o` 裡，所以連結編輯器把 PLT32 降為 PC32 |
| 指向 `puts` 兩次與 `printf` 兩次的 `R_X86_64_PLT32` | 4 | PLT 項目與 GOT 槽位 | 未定義，由共享函式庫提供 |
| `fns[]` 裡指向 `grade` 的 `R_X86_64_64` | 2 | `R_X86_64_RELATIVE` | PIE 中的絕對欄位 |

兩個匯入產生 48 位元組的 `.plt`（PLT0 加上兩個 16 位元組的項目）、40 位元組的 `.got.plt`（三個保留槽位加兩個），以及 48 位元組的 `.rela.plt`。兩筆相對紀錄產生 48 位元組的 `.rela.dyn`。這些數字來自把規格套用到我們的紀錄上。手工打造的 `tiny-dyn-x86_64` 為同樣兩個匯入實作了這份規劃中的 PLT 部分，它的大小與規劃相符。

自 binutils 2.31（H.J. Lu，2018-02-13）與 LLVM 7.0.0（D43383，2018-02-20）起，編譯器對每一次呼叫都寫 `PLT32`，不論符號有沒有定義。由連結編輯器來決定。因此目的檔裡的 `PLT32` 只表示「一次呼叫」，完全不代表會不會有 PLT 項目。另外兩種類型會出現在其他建置裡。`R_X86_64_GOTPCRELX` 與 `R_X86_64_REX_GOTPCRELX`（`G + GOT + A - P`）要求一個不經 PLT 的 GOT 槽位，由 `-fno-plt` 產生；當符號是區域的時，連結編輯器可以把它鬆弛（relax）成直接的 `lea` 或 `call`（psABI 附錄 B）。`R_X86_64_32` 與 `R_X86_64_32S` 在 PIE 中裝不下一個位址，連結會失敗。這兩類都沒有出現在我們的兩個目的檔裡。

## 動態區段、PLT 與 GOT

gABI 第 5 章說，參與動態連結的可執行檔有一個 `PT_INTERP` 程式標頭，它必須位於任何可載入節區段之前，以及一個涵蓋 `.dynamic` 區段的 `PT_DYNAMIC`。這個區段是一個 `Elf64_Dyn` 配對的陣列，每對是一個有號標籤與一個值，以 `DT_NULL` 結尾。

`tiny-dyn-x86_64` 是 `build_tiny_dyn_elf.py` 依照 gABI 與 psABI 寫出的 5,184 個位元組。它的動態區段在 `0x1000` 存放十二個配對：

| 標籤 | 編號 | 值 | 意義 |
|---|---|---|---|
| `DT_NEEDED` | 1 | `libc.so.6` | 一個字串表偏移 `0xb`，要載入的函式庫 |
| `DT_HASH` | 4 | `0x1a0` | SysV 雜湊表 |
| `DT_STRTAB` | 5 | `0x188` | `.dynstr` |
| `DT_SYMTAB` | 6 | `0x140` | `.dynsym`，每個項目 24 位元組 |
| `DT_STRSZ` | 10 | `0x15` | 21 個位元組的字串 |
| `DT_SYMENT` | 11 | `0x18` | 24 |
| `DT_PLTGOT` | 3 | `0x10c0` | `.got.plt` |
| `DT_PLTRELSZ` | 2 | `0x30` | 兩筆 24 位元組的紀錄 |
| `DT_PLTREL` | 20 | 7 | 紀錄是 `DT_RELA` |
| `DT_JMPREL` | 23 | `0x1b8` | `.rela.plt` |
| `DT_FLAGS_1` | `0x6ffffffb` | `0x08000000` | `DF_1_PIE`，一個 GNU 標籤 |
| `DT_NULL` | 0 | 0 | 結束 |

gABI 說明了 `DT_JMPREL` 為什麼獨立出來：它「holds the address of relocation entries associated solely with the procedure linkage table. Separating these relocation entries lets the dynamic linker ignore them during process initialization, if lazy binding is enabled.」（存放只與程序連結表相關的重定位項目的位址。把這些重定位項目分開，可以讓動態連結器在啟用延遲綁定時，於行程初始化期間忽略它們。）`DT_FLAGS` 裡的 `DF_BIND_NOW`、`DT_FLAGS_1` 裡的 `DF_1_NOW`，或環境變數中的 `LD_BIND_NOW`，都會關掉延遲綁定，讓動態連結器在啟動時就處理它們。

### PLT0 與 puts 的項目

psABI 5.2 節在圖 5.2 中給出兩種形狀。以下是我們檔案的位元組：

```text
     1f0: ff 35 d2 0e 00 00    pushq  0xed2(%rip)      # 0x10c8 = GOT+8
     1f6: ff 25 d4 0e 00 00    jmpq   *0xed4(%rip)     # 0x10d0 = GOT+16
     1fc: 0f 1f 40 00          nopl   (%rax)

     200: ff 25 d2 0e 00 00    jmpq   *0xed2(%rip)     # 0x10d8 = GOT+24, the slot for puts
     206: 68 00 00 00 00       pushq  $0x0             # index 0 into DT_JMPREL
     20b: e9 e0 ff ff ff       jmp    0x1f0            # PLT0
```

把算術做一次。RIP 相對位移是相對於下一條指令。`0x1f6 + 0xed2 = 0x10c8`，也就是 `.got.plt + 8`。`0x1fc + 0xed4 = 0x10d0`，也就是 `.got.plt + 16`。`0x206 + 0xed2 = 0x10d8`，第四個槽位。`0x210 - 0x20 = 0x1f0`，即 PLT0。每個項目 16 個位元組，所以 `exit` 的項目從 `0x210` 開始，推入 `$0x1`，並讀取 `0x10e0`。

GOT 保留三個槽位。psABI 5.2：第零個項目存放 `_DYNAMIC` 的位址，而且「entries one and two in the global offset table also are reserved」（全域偏移表的第一與第二個項目也是保留的）。我們的 `.got.plt` 內容是 `0x1000, 0, 0, 0x206, 0x216`。glibc 載入檔案時，會在第一個槽位填入它的 `struct link_map`，在第二個槽位填入 `_dl_runtime_resolve`。第三個槽位在檔案中存放 `0x206`，也就是 `puts@plt` 裡的那條 `pushq`。psABI：這個槽位「initially ... holds the address of the following pushq instruction」（一開始存放的是緊接著的 pushq 指令的位址）。

所以第一次呼叫會執行 `call 0x200`，`jmpq *0x10d8` 落在 `pushq $0` 上，`jmp 0x1f0` 推入 GOT+8 並透過 GOT+16 跳進解析器；解析器讀取 `DT_JMPREL` 的第 0 筆紀錄 `R_X86_64_JUMP_SLOT puts`，在 `libc.so.6` 裡查找 `puts`，把它的位址寫進 `0x10d8`，再跳過去。第二次呼叫則執行 `call`、`jmpq *0x10d8`，然後就到了。Drepper 寫道「the overhead for all but the first call is therefore 'only' one indirect jump」（因此除了第一次呼叫之外，額外成本「只有」一次間接跳躍）。psABI 關於 `%r11` 的註腳解釋了第 38 課裡的一個暫存器選擇：它是一個暫用暫存器，因此「code in the PLT need not spill any registers」（PLT 裡的程式碼不需要溢出任何暫存器）。

`.text` 裡的呼叫點在 `0x227` 的內容是 `e8 d4 ff ff ff`，而 `0x22c - 0x2c = 0x200`。`llvm-objdump` 為它印出 `callq 0x200 <puts@plt>`，並從 `.rela.plt` 的紀錄為這個項目命名，`plt_entries()` 也是這樣命名的。

### 這個檔案沒有的東西

這個檔案沒有 `PT_GNU_RELRO`。Jakub Jelinek 在 2004-01-06 於 binutils 郵件列表上提出了 RELRO：把只在重定位期間被寫入的區段搬到可寫入節區段的開頭，讓動態連結器之後可以用 `mprotect` 把它們設為唯讀。GNU ld 的預設腳本把 `.init_array`、`.fini_array`、`.data.rel.ro`、`.dynamic` 與 `.got` 放在範圍內，而 `.got.plt` 只把三個保留槽位（24 個位元組）放在範圍內，因為其他槽位是延遲寫入的。這就是部分 RELRO。`-z now` 會設定 `DF_BIND_NOW`，並把整個 `.got.plt` 放進範圍內，也就是完整 RELRO，因為啟動之後就不再有任何寫入。glibc 的 `_dl_protect_relro` 會對按頁面對齊的範圍呼叫 `mprotect(start, end - start, PROT_READ)`。`-fno-plt` 在編譯器這一側又更進一步：呼叫經由 `jmpq *name@GOTPCREL(%rip)`，延遲綁定變得不可能，而 GCC 的手冊說「all external symbols are resolved at load time」（所有外部符號都在載入時解析）。

這個檔案也沒有版本區段。一次對 `libc.so.6` 的真實連結，會加上 `.gnu.version`（每個 `.dynsym` 項目一個 `Elfxx_Half`）以及 `.gnu.version_r`（每個函式庫一個 `Verneed`，每個版本名稱一筆 `Vernaux` 紀錄）。`printf@GLIBC_2.2.5` 的意思是：`printf` 在 `.gnu.version` 中的項目存放一個索引，在 `vn_file` 為「libc.so.6」的那個 `Verneed` 底下，`vna_other` 等於該索引的 `Vernaux`，其 `vna_name` 為「GLIBC_2.2.5」。索引 0 是區域，1 是全域，第 15 位元（`VERSYM_HIDDEN`，`0x8000`）會對連結編輯器隱藏一個版本。

雜湊表是一個 SysV `DT_HASH`，有一個桶與一條三個項目的鏈，共 24 個位元組。動態連結器需要 `DT_HASH` 或 `DT_GNU_HASH` 才能在檔案中查找符號。這個檔案沒有匯出任何東西，而且沒有在這裡執行過，所以 glibc 是否接受只有一個桶的雜湊表，仍未經驗證。

### .dynsym、.symtab 與 strip

gABI 把 `.dynsym` 與 `.dynstr` 定為會配置的區段，把 `.symtab` 與 `.strtab` 定為不配置的區段。動態連結器讀前一組，從不讀後一組。Drepper：「The normal symbol table is not used at run-time and it is therefore not necessary to strip a binary of it. It has no impact on performance.」（一般的符號表在執行期不會被使用，因此沒有必要把它從二進位檔中去除。它對效能沒有影響。）

GNU `strip --strip-all` 會移除 `.symtab`、`.strtab`、`.debug_*` 與 `.comment`。每個會配置的區段都留著：`.interp`、`.dynsym`、`.dynstr`、`.gnu.hash`、`.gnu.version*`、`.rela.dyn`、`.rela.plt`、`.plt`、`.text`、`.rodata`、`.eh_frame`、`.init_array`、`.dynamic`、`.got`、`.got.plt`、`.data`、`.bss`，以及各種 note。區段標頭會保留，除非你加上 `--strip-section-headers`（binutils 2.41）或執行 `llvm-strip --strip-sections`。`--strip-debug` 會保留符號。`--only-keep-debug` 寫出除錯檔，`--add-gnu-debuglink` 從去除符號的檔案指名它，並在 `.gnu_debuglink` 裡放一個 CRC32；`ld --build-id` 則寫出 `.note.gnu.build-id`，讓除錯器可以把兩者配對起來。

## COFF 目的檔

`clang -target x86_64-pc-windows-msvc -O1 -fno-asynchronous-unwind-tables -c` 產生了 `main-x86_64.obj` 與 `ledger-x86_64.obj`。PE Format 頁面定義了目的檔的結構：一個 20 位元組的檔案標頭、沒有選用標頭、一張由 40 位元組項目組成的區段表、一張由 18 位元組紀錄組成的符號表，以及每個區段各自的 10 位元組重定位紀錄。

`code/main.py` 裡的 `CoffObject` 讀取這四樣東西。檔案標頭表示機器為 `0x8664`、10 個區段、37 筆符號紀錄、`SizeOfOptionalHeader` 為 0。區段表列出 `.text`、`.data`、`.bss`、六個名為 `.rdata` 的區段，以及 `/16`。以 `/` 開頭的名稱是字串表中的十進位偏移，而字串表的開頭是它自己四個位元組的大小；`/16` 解析為 `.llvm_addrsig`，也就是 `llvm-objdump -h` 印出的名稱。

這 37 筆紀錄包含輔助紀錄。一個區段符號（儲存類別 3）帶著一筆輔助紀錄，存放區段長度、重定位數量、一個總和檢查碼與一個 COMDAT 選擇。其中五個 `.rdata` 區段的選擇為 2，即「any」，各自以一個 MSVC 修飾過的名稱存放一個字串常值：`??_C@_04JDDJEAHN@even?$AA@` 是字串「even」。連結編輯器對每一個只保留一份。最後一筆紀錄是 `.file`，帶有輔助紀錄「main.c」。`llvm-objdump -t` 把它們印成 `[ 0]`、`AUX scnlen ...`、`[ 2]` 等等，跳過輔助紀錄的索引，而測試把我們的索引與名稱配對跟這段文字做比較。

重定位：`.text` 裡有 14 筆 `IMAGE_REL_AMD64_REL32`，`.rdata` 裡有 4 筆 `IMAGE_REL_AMD64_ADDR64`。`REL32` 是「the 32-bit relative address from the byte following the relocation」（從重定位之後那個位元組算起的 32 位元相對位址）。這就是把 `-4` 內建進去的 `R_X86_64_PC32`：ELF 紀錄帶有加數 `-4`，因為這種紀錄有加數欄位，而 COFF 紀錄沒有。`ledger-x86_64.obj` 有三筆 `REL32`，位於 `0x36`、`0x84` 與 `0x93`，而第 32 課的 `ledger-x86_64-O1.o` 的三筆 `R_X86_64_PC32` 也位於同樣三個偏移。程式碼相同，兩種格式的差別只在那個 4 寫在哪裡。`ADDR64` 是一個八位元組的絕對位址，也就是字串指標組成的 `labels` 表，它在映像中會變成一筆基底重定位，就像 `R_X86_64_64` 變成 `R_X86_64_RELATIVE` 一樣。

| | ELF `Elf64_Rela` | COFF 重定位 | Mach-O `relocation_info` |
|---|---|---|---|
| 紀錄大小 | 24 位元組 | 10 位元組 | 8 位元組 |
| 欄位 | 偏移、`r_info` 裡的類型與符號、加數 | 偏移、符號索引、類型 | 位址，接著一個 32 位元字組，含 symbolnum:24、pcrel:1、length:2、extern:1、type:4 |
| 加數 | 明確寫出 | 沒有，存在欄位本身 | 沒有，或在真正的紀錄之前放一筆 `ARM64_RELOC_ADDEND` 紀錄 |
| 對 `puts` 的呼叫 | `R_X86_64_PLT32 puts-0x4` | `IMAGE_REL_AMD64_REL32 puts` | `ARM64_RELOC_BRANCH26 _puts` |

## PE 映像：匯入、匯出與基底重定位

`tiny-x86_64.exe` 是 `build_tiny_pe.py` 寫出的 2,560 個位元組。它的工作跟小型 ELF 一樣：從 `msvcrt.dll` 呼叫 `puts` 與 `exit`。它還匯出一個名稱並帶有一筆基底重定位，所以這一課需要的三個目錄都在。`pefile` 2024.8.26 與 `llvm-objdump -p` 都能讀它，兩者的擷取結果都是測試資料。

走過一遍標頭。MS-DOS stub 以 `MZ` 開頭，在偏移 `0x3c` 存放 `e_lfanew`，值為 `0x40`。在 `0x40` 是簽章 `PE\0\0`。接著是 COFF 檔案標頭：機器 `0x8664`、4 個區段、`SizeOfOptionalHeader` 240、特性 `0x22`（可執行映像、可處理大位址）。選用標頭以 `Magic` 欄位開頭，值 `0x20b` 代表 PE32+。`AddressOfEntryPoint` 為 `0x1000`，`ImageBase` 為 `0x140000000`，`SectionAlignment` 為 `0x1000`，`FileAlignment` 為 `0x200`，`SizeOfImage` 為 `0x5000`，`Subsystem` 為 3（主控台）。`DllCharacteristics` `0x8160` 解碼為 `HIGH_ENTROPY_VA 0x0020`、`DYNAMIC_BASE 0x0040`、`NX_COMPAT 0x0100` 與 `TERMINAL_SERVER_AWARE 0x8000`。接著是 16 個由 RVA 與大小組成的資料目錄。其中四個有設定：Export 在 `0x2080`，大小 `0x4d`；Import 在 `0x2000`，大小 `0x28`；Base Relocation 在 `0x4000`，大小 `0xc`；IAT 在 `0x2040`，大小 `0x18`。

映像中的位址是 RVA，也就是相對於載入基底的偏移。區段表把它們對應到檔案偏移：`.text` RVA `0x1000` 位於檔案 `0x200`，`.rdata` RVA `0x2000` 位於 `0x400`，`.data` RVA `0x3000` 位於 `0x600`，`.reloc` RVA `0x4000` 位於 `0x800`。`PeImage.rva_to_offset()` 就是這張表。

### 匯入目錄

在 RVA `0x2000` 有一個由 20 位元組匯入描述子組成的陣列，以一個全零描述子結尾。我們的只有一個：Import Lookup Table `0x2028`、時間戳記 0、轉送鏈 0、名稱 `0x2068`、Import Address Table `0x2040`。名稱 RVA 指向「msvcrt.dll」。查找表存放以零結尾的 64 位元項目。第 63 位元被設起來代表依序數匯入，序數放在第 15 到 0 位元。第 63 位元為零代表第 30 到 0 位元是一個 hint/name 項目的 RVA：一個 16 位元的 hint，即「an index into the export name pointer table」（匯出名稱指標表的索引），接著是 ASCII 名稱。我們的是 `0x2058`（hint 0，「puts」）與 `0x2060`（hint 0，「exit」）。

規格說 IAT「identical to the contents of the import lookup table until the image is bound」（在映像被綁定之前，與匯入查找表的內容相同）。我們位於 `0x2040` 的 IAT 存放同樣兩個 RVA，測試會檢查 `0x2028` 的 24 個位元組等於 `0x2040` 的 24 個位元組。「During binding, the entries in the import address table are overwritten with the 32-bit (for PE32) or 64-bit (for PE32+) addresses of the symbols that are being imported.」（綁定期間，匯入位址表中的項目會被覆寫成被匯入符號的 32 位元（PE32）或 64 位元（PE32+）位址。）Windows 載入器會在進入點執行之前完成這件事。沒有延遲綁定，也沒有樁。程式碼直接取用槽位：

```text
    100b: ff 15 2f 10 00 00    call qword ptr [rip + 0x102f]   # 0x1011 + 0x102f = 0x2040, the IAT slot of puts
    1013: ff 15 2f 10 00 00    call qword ptr [rip + 0x102f]   # 0x1019 + 0x102f = 0x2048, the IAT slot of exit
```

`FF /2` 是間接近程呼叫。這兩條指令的位元組相同，因為它們彼此相隔八個位元組，讀取的槽位也彼此相隔八個位元組。`iat_calls()` 在程式碼區段裡掃描 `ff 15`，加上六與位移量，再從匯入目錄為槽位命名。

### 匯出目錄

在 RVA `0x2080` 是 40 位元組的匯出目錄表：旗標、時間戳記、版本、一個指向「tiny-x86_64.exe」的名稱 RVA、序數基底 1、1 個位址表項目、1 個名稱指標。接著是三張表。位於 `0x20a8` 的 Export Address Table 存放一個 RVA `0x1000`。位於 `0x20ac` 的 Export Name Pointer Table 存放一個指向字串「tiny_entry」的 RVA。位於 `0x20b0` 的 Export Ordinal Table 存放一個 16 位元、未加偏差的索引 0。名稱 `k` 對應到位址項目 `ordinals[k]`，而匯出的序數是 `ordinals[k] + ordinal base`。規格還有一條我們用不到的規則：指向匯出區段內部的位址項目，是一個像 `MYDLL.expfunc` 這樣的轉送字串；而名稱指標表「ordered lexically to allow binary searches」（依字典順序排列，以便二分搜尋）。

### 基底重定位

`.reloc` 存放一個個區塊。每個區塊以一個頁面 RVA 與區塊大小開頭，接著是 16 位元的項目，最高四位元是類型，最低十二位元是頁面內偏移。我們唯一的區塊：頁面 `0x3000`、大小 12、項目 `0xa000`（類型 10，`IMAGE_REL_BASED_DIR64`，偏移 0），以及一個類型 0 的填充項目 `IMAGE_REL_BASED_ABSOLUTE`。RVA `0x3000` 的八個位元組存放 `0x1400020d0`，也就是映像基底加上字串「linked by hand」的 RVA。如果載入器把映像放在其他地方，它會把差值加到那個欄位上。規格：「Image files do not contain COFF relocations ... An image contains relocation information in the form of base relocations in the .reloc section (unless the image has the IMAGE_FILE_RELOCS_STRIPPED attribute).」（映像檔不包含 COFF 重定位……映像以 .reloc 區段中的基底重定位形式攜帶重定位資訊（除非映像帶有 IMAGE_FILE_RELOCS_STRIPPED 屬性）。）目前的 link.exe 預設開啟 `/DYNAMICBASE`，所以映像都帶有 `.reloc` 與 `DYNAMIC_BASE`。

PE 映像沒有符號表可以去除。檔案標頭的 `PointerToSymbolTable`「should be zero for an image because COFF debugging information is deprecated」（對映像來說應該是零，因為 COFF 除錯資訊已被棄用），名稱則存放在另一個 PDB 裡。每個映像中都會留存的，是匯入目錄、匯出目錄，以及 64 位元程式碼的 `.pdata`，它的 `RUNTIME_FUNCTION` 項目指出每個會配置堆疊或呼叫其他函式的函式的起點與終點。葉函式不在其中。

## Mach-O 映像：載入命令、樁與間接符號表

`ledger_main` 是連結好的 arm64 可執行檔。`otool -h` 印出 19 個載入命令與旗標 `0x00200085`。`MH_NOUNDEFS 0x1`、`MH_DYLDLINK 0x4`、`MH_TWOLEVEL 0x80` 與 `MH_PIE 0x200000` 加起來就是這個值。這 19 個命令是四個 `LC_SEGMENT_64`（`__PAGEZERO`、`__TEXT`、`__DATA_CONST`、`__LINKEDIT`）、兩個 `LC_LOAD_DYLIB`（先是 `@rpath/libledger.dylib`，再來是 `/usr/lib/libSystem.B.dylib`），以及 `LC_DYLD_CHAINED_FIXUPS`、`LC_DYLD_EXPORTS_TRIE`、`LC_SYMTAB`、`LC_DYSYMTAB`、`LC_LOAD_DYLINKER`、`LC_UUID`、`LC_BUILD_VERSION`、`LC_SOURCE_VERSION`、`LC_MAIN`、`LC_RPATH`、`LC_FUNCTION_STARTS`、`LC_DATA_IN_CODE` 與 `LC_CODE_SIGNATURE` 各一個。`MachoFile.command_names()` 回傳的清單與 `otool -l` 相同，順序也相同。

`__TEXT` 從 `0x100000000` 開始。`__text` 是位於 `0x100000558` 的 256 個位元組，只有 `main`，因為四個 ledger 函式住在 dylib 裡。`__stubs` 是位於 `0x100000658` 的 84 個位元組，七個十二位元組的樁。`__DATA_CONST` 從 `0x100004000` 開始，裡面有 `__got`（64 個位元組，八個指標槽位，區段類型為 `S_NON_LAZY_SYMBOL_POINTERS`）與 `__const`（32 個位元組，即 `main.c` 的 `fns[]` 與 `names[]` 兩張表）。

### 手動解讀一個樁

`_puts` 的樁位於 `0x100000694`：

```text
    30 00 00 90    adrp x16, 0x100004000
    10 1e 40 f9    ldr  x16, [x16, #0x38]
    00 02 1f d6    br   x16
```

`0x90000030` 是 `adrp`。暫存器是最低五個位元，16。`immlo` 是第 30 到 29 位元，0。`immhi` 是第 23 到 5 位元，1。值為 `immhi << 2 | immlo = 4`，單位是 4,096 位元組的頁面，所以目標頁面是這條指令所在的頁面 `0x100000000` 加上 `0x4000`。`0xf9401e10` 是帶無號 12 位元偏移、以 8 縮放的 `ldr`：第 21 到 10 位元是 7，乘以 8 是 `0x38`，所以這次載入讀取 `0x100004038`。`0xd61f0200` 是 `br x16`。ld64 原始碼裡的 arm64 樁，正是這個三條指令的 `StubAtom`。

槽位屬於哪個名稱，來自間接符號表。`LC_DYSYMTAB` 指向 15 個符號表索引。一個樁區段在 `reserved1` 裡說明它那一段索引從哪裡開始，在 `reserved2` 裡說明每個樁有多大（12）。一個指標區段使用 `reserved1`，每個槽位八個位元組。`__stubs` 從索引 0 開始，`__got` 從索引 7 開始，所以第 5 個樁對應到符號表項目 10，也就是 `_puts`，而 `__got` 的第 7 個槽位對應到同一個項目。`otool -Iv` 印出這兩段，`indirect_table()` 重現了每一列。

### 二層命名空間

`nm -m` 印出 `(undefined) external _puts (from libSystem)` 與 `(undefined) external _grade (from libledger)`。函式庫資訊來自符號紀錄本身。`nlist.h` 把 `GET_LIBRARY_ORDINAL(n_desc)` 定義為 `n_desc` 的第 15 到 8 位元：1 代表第一個 `LC_LOAD_DYLIB`，2 代表第二個，`0xfe` 代表動態查找，`0xff` 代表可執行檔本身。`ld(1)`：「With -two_levelnamespace (the default), the linker only searches dylibs on the command line for symbols, and records in which dylib they were found.」（使用 -two_levelnamespace（預設）時，連結器只在命令列上的 dylib 中搜尋符號，並記錄它們是在哪個 dylib 中找到的。）`nm_lines()` 從 `n_type`、`n_sect`、`n_desc` 與 `n_value` 呈現這十二筆紀錄，測試把它的輸出與擷取到的 `nm -m` 逐行比較。用 `-Wl,-flat_namespace` 重新連結，再讀 `otool -h`，就會看到 `MH_TWOLEVEL` 位元消失。

## 鏈式修補，逐位元組解讀

`LC_DYLD_CHAINED_FIXUPS` 是一個 `linkedit_data_command`：`dataoff 0x8000`、`datasize 208`。這 208 個位元組遵循 `fixup-chains.h`。

標頭是七個 32 位元欄位：`fixups_version 0`、`starts_offset 32`、`imports_offset 80`、`symbols_offset 112`、`imports_count 8`、`imports_format 1`（`DYLD_CHAINED_IMPORT`）、`symbols_format 0`（未壓縮）。`llvm-objdump --macho --chained-fixups` 會印出這七個值，測試會加以比較。

在偏移 32 是 `dyld_chained_starts_in_image`：`seg_count 4` 與四個偏移，每個節區段一個，沒有修補的節區段為零。只有 `__DATA_CONST` 有。它的 `dyld_chained_starts_in_segment` 內容是 `size 24`、`page_size 0x4000`、`pointer_format 6`（`DYLD_CHAINED_PTR_64_OFFSET`，「target is vm offset」）、`segment_offset 0x4000`、`max_valid_pointer 0`、`page_count 1`，以及一個值為 0 的 `page_start`。`DYLD_CHAINED_PTR_START_NONE`（`0xffff`）則代表一個沒有修補的頁面。

鏈從檔案偏移 `0x4000 + 0` 開始。每個 64 位元字組帶著兩件事：要在那裡寫入什麼，以及下一個字組在哪裡。

```text
  dyld_chained_ptr_64_bind    ordinal:24  addend:8  reserved:19  next:12  bind:1 = 1
  dyld_chained_ptr_64_rebase  target:36   high8:8   reserved:7   next:12  bind:1 = 0
```

讀第一個字組 `0x8010000000000000`。第 63 位元被設起來，是一次綁定。`next` 是第 62 到 51 位元，`0x002`，單位是 4 個位元組，所以下一個修補在 8 個位元組之後。序數是 0。讀位於 `0x4058` 的第十二個字組 `0x00000000000006db`。第 63 位元為零，是一次重定基底（rebase）。`next` 為 0，鏈到此結束。目標是 `0x6db`，一個 vm 偏移，加上映像基底 `0x100000000` 就成了 `0x1000006db`，也就是 `__cstring` 裡的字串「odd」。它前面的字組 `0x00100000000006d6`，則把 `names[0]` 重定基底到「even」。

這次走訪會經過十二個字組：`__got` 裡八次序數 0 到 7 的綁定、`__const` 裡兩次序數 0 的綁定（`fns[]` 的兩個項目都指向 `_grade`），以及 `names[]` 的兩次重定基底。`chained_fixups()` 連同檔案偏移與原始字組一起回傳它們，測試把這十二組 `(offset, raw)` 配對與 `dyld_info -fixup_chain_details` 比較，後者對第一個字組印出 `raw: 0x8010000000000000 bind: (next: 002, bindOrdinal: 0x000000)`。

位於偏移 80 的匯入表有八個 32 位元項目：`lib_ordinal:8`、`weak_import:1`、`name_offset:23`，名稱位於偏移 112。序數 0 到 3 是來自函式庫 1 的 `_grade`、`_grade_label`、`_percent_change`、`_total`，4 到 7 是來自函式庫 2 的 `___stack_chk_fail`、`___stack_chk_guard`、`_printf`、`_puts`。`fixup_rows()` 把兩張表合併成 `dyld_info -fixups` 印出的那些行，例如 `__DATA_CONST __got 0x100004038 bind libSystem/_puts`，測試會比較全部十二行。

所以 `0x100004038` 上的「損壞指標」其實是匯入 7。dyld 在載入時走訪這條鏈一次，把 `_puts` 的位址寫進那個槽位。Apple 的 WWDC22 議程是這樣說的：「in the 64-bit pointer location in DATA, some of the bits contain the offset to the next fixup location. Also packed in there is a bit that says if the fixup is a bind or a rebase.」（在 DATA 裡的 64 位元指標位置中，有些位元存放到下一個修補位置的偏移。裡面還塞了一個位元，說明這個修補是綁定還是重定基底。）Xcode 13 讓這個格式成為部署目標 macOS 12 或 iOS 15 時的預設，Xcode 13.3 再擴及 macOS 11 與 iOS 13.4。這個格式沒有延遲綁定。每個槽位都在 `main` 執行之前綁定。

### 它所取代的配置

`ledger_main_nochain` 是加上 `-Wl,-no_fixup_chains` 的同一次連結。它改用 `LC_DYLD_INFO_ONLY`，帶有四張以位元組碼編寫的表：rebase 8 個位元組、bind 72、lazy bind 120、export 64。它還有三個鏈式檔案沒有的區段：`__TEXT,__stub_helper`（108 個位元組）、只有 16 個位元組的 `__got`（存放 `___stack_chk_guard` 與 `dyld_stub_binder`），以及 `__DATA,__la_symbol_ptr`（56 個位元組，七個槽位）。`dyld_info -fixups` 列出七列 `lazy-bind`，以及七筆把每個延遲槽位指向它在 `__stub_helper` 裡自己的跳板（trampoline）的重定基底。跳板推入一個索引，然後跳到 `dyld_stub_binder`，由它解析名稱並寫入槽位。這就是上一節的 PLT 與 GOT 換成 Mach-O 的形狀：`__la_symbol_ptr` 是 `.got.plt`，`__stub_helper` 是 PLT0 與 `pushq $index`，`dyld_stub_binder` 是 `_dl_runtime_resolve`。`code/main.py` 回報這個檔案的偏移與區段，但不解碼綁定操作碼；練習實驗會要求你做這件事。

### 匯出字典樹

`LC_DYLD_EXPORTS_TRIE` 是一棵前綴樹。每個節點先是一個 uleb128 的終端大小；如果它不為零，接著是 uleb128 的旗標與 uleb128 的偏移；然後是一個位元組的子節點數量，以及每個子節點的一條字串邊與一個 uleb128 節點偏移。`exports_trie()` 會走訪它。對 `libledger.dylib`，它回傳 `_percent_change 0x410`、`_grade 0x428`、`_total 0x464`、`_grade_label 0x498`，正是 `dyld_info -exports` 印出的四個偏移。對可執行檔，它回傳 `__mh_execute_header`、`_fns` 與 `_main`。

## strip 留下了什麼

Apple 的 `strip(1)` 說，對一個動態連結的可執行檔不加任何選項時，它的行為就像 `-u -r`：保留未定義符號與被動態參照的符號。`-x` 移除區域符號。`-N` 移除整個符號表與字串表。「For dynamic shared libraries, the maximum level of stripping is usually -x」（對動態共享函式庫來說，去除符號的最高程度通常是 -x），因為「Only global symbols are used by the dynamic linking process」（動態連結過程只會用到全域符號）。

在我們的測試資料上觀察到的結果如下。`strip ledger_main` 讓 `LC_SYMTAB` 從 12 筆紀錄變成 10 筆，移除了 `_main`、`_fns` 與 `_names`。八個未定義的匯入留了下來，因為 dyld 需要它們的名稱來綁定；`__mh_execute_header` 也留了下來，因為它是 `REFERENCED_DYNAMICALLY`。第十筆紀錄是一個類型為 `N_OPT`、名為 `radr://5614542` 的 stab，Apple 的工具寫入它，讓這張表永遠不會是空的；`nm` 不會印出它。去除符號的程式印出與原版相同的三行，並以 0 結束。`LC_FUNCTION_STARTS` 仍然有一個起點，`main`。

不加選項的 `strip libledger.dylib` 做得比手冊所說通常的 `-x` 更多：`LC_SYMTAB` 有 0 筆紀錄，`nm` 印出「no symbols」。匯出字典樹仍然在同樣的偏移列出四個函式，因為 dyld 是透過字典樹綁定，從不透過 `LC_SYMTAB`。`LC_FUNCTION_STARTS` 仍然列出四個起點。實驗 C 會把一份新的 `main.c` 連結到去除符號的 dylib，證明連結編輯器同樣靠字典樹運作。

| 項目 | `--strip-all` 之後的 ELF | PE 映像 | `strip` 之後的 Mach-O |
|---|---|---|---|
| 靜態符號表 | 消失 | 映像中從來沒有 | 區域與已定義的名稱消失，未定義的匯入保留 |
| 載入器要綁定的名稱 | `.dynsym` 與 `.dynstr` 保留 | 匯入目錄保留 | 匯入保留在 `LC_SYMTAB` 與鏈式匯入表中 |
| 匯出的名稱 | `.dynsym` 保留 | 匯出目錄保留 | 匯出字典樹保留 |
| 函式起點 | `.eh_frame` 的 FDE，除非建置時沒有 unwind 表 | 非葉函式的 `.pdata` | `LC_FUNCTION_STARTS` 保留 |
| 除錯資訊 | `.debug_*` 消失 | 在 PDB 裡，從不在映像中 | 在 dSYM 裡，從不在映像中 |
| 區段或載入命令標頭 | 保留，除非 `--strip-section-headers` | 保留 | 保留 |

## 在沒有符號的情況下找出函式

`static-arm64-O2` 把 `main-arm64-O2.o` 與 `ledger-arm64-O2.o` 連結成一個可執行檔，`__text` 裡有五個函式。未去除符號檔案的 `nm -n` 就是標準答案：`_main` 在 `0x100000500`（244 個位元組）、`_percent_change` 在 `0x1000005f4`（24）、`_grade` 在 `0x10000060c`（60）、`_total` 在 `0x100000648`（248）、`_grade_label` 在 `0x100000740`（72）。`static-arm64-O2.stripped` 在 `__text` 裡沒有任何 `N_SECT` 符號。`FunctionFinder` 對它執行四種方法，`score()` 把每份清單跟標準答案比較。

### LC_FUNCTION_STARTS

這個命令指向 `__LINKEDIT` 裡的九個位元組：`80 0a f4 01 18 3c f8 01 00`。格式是 uleb128 差值，第一個差值從 `__TEXT` 的位址算起。`80 0a` 是 `0x500`，所以第一個起點是 `0x100000500`。`f4 01` 是 `0xf4`，所以是 `0x1000005f4`。`18` 得到 `0x10000060c`，`3c` 得到 `0x100000648`，`f8 01` 得到 `0x100000740`，而 `00` 結束這份清單。五個全中，沒有誤判，在 `-O0` 與 `-O2` 皆然。連結編輯器為堆疊回溯器（unwinder）與當機回報器寫下這張表，而 `strip` 不會動它。Ghidra 在它的「Mach-O Function Starts」分析器裡讀取它，`dyld_info -function_starts` 會印出它，LIEF 則把它公開為 `function_starts`。

### 序言掃描

Ghidra 的 AARCH64 起點樣式以 `fd 7b bf a9` 開頭，也就是 `stp x29, x30, [sp, #-0x10]!`。在我們的檔案上，它在兩個層級都是 5 個找到 0 個。clang 先產生 `sub sp, sp, #N`，再產生帶正偏移的 `stp x29, x30, [sp, #M]`，所以前索引（pre-index）形式從來不會出現。針對 `sub sp, sp, #imm` 的遮罩 `(word & 0xff0003ff) == 0xd10003ff`，在每個函式都有堆疊框的 `-O0` 找到 5 個中的 5 個；在 `-O2` 只找到 5 個中的 1 個，因為 `percent_change`、`grade`、`total` 與 `grade_label` 都是完全沒有堆疊框的葉函式。`percent_change` 以 `cbz w0, ...` 開頭。序言掃描回報的是編譯器選擇產生的東西，而第 38 課示範過那有多常是什麼都沒有。

兩種掃描在這裡都沒有產生誤判，因為程式很小。單一位元組的樣式，例如 x86-64 上 `push rbp` 的 `55`，會在其他指令內部命中，這就是為什麼 Ghidra 的 x86-64 樣式檔會把一個像 `55 48 89 e5` 這樣的後樣式，跟一個像 `ret` 或 `nop` 這樣、必須結束前一個函式的前樣式配成一對。

### 呼叫目標

`__text` 裡的每個 `bl` 都指向一個函式起點，因為 `bl` 到某個函式的中間，是編譯器對 C 不會產生的東西。編碼是 `0x94000000` 加上一個有號 26 位元的字組偏移。位於 `0x1000005a0` 的 `bl` 內容是 `3d 00 00 94`：`0x3d` 是 61，乘以 4 是 `0xf4`，所以目標是 `0x100000694`。在 `ledger_main` 裡，那是 `_puts` 的樁。在靜態建置中，`call_targets()` 收集落在 `__text` 內的目標，丟掉落在 `__stubs` 的目標，再加上 `LC_MAIN` 的進入點，因為沒有任何東西會呼叫 `main`。兩個層級都是五個全中。Nucleus（Andriesse、Slowinska、Bos，2017）就是在這個想法上，為編譯器產生的程式碼建立函式偵測；Andriesse 等人在 2016 年也量測到，函式邊界是反組譯中最困難的部分，比指令邊界更難。

## FLIRT 形狀的簽章

Hex-Rays 在它的文件中描述了 FLIRT：一個樣式是「first 32 bytes of a function where all variant bytes are marked」（函式的前 32 個位元組，所有會變動的位元組都被標記），會變動的位元組來自修補與外部參照，樣式存放在一棵樹裡；在樣式之外，「we calculate the CRC16 of the bytes starting from position 33 until the first variant byte」（我們計算從第 33 個位置起、直到第一個會變動位元組為止的位元組的 CRC16），並儲存這段長度。樣式與 CRC 都相同的兩個函式，先用一個它們不同之處的尾端位元組區分，再用它們參照的名稱區分。沒有任何東西能區分的碰撞，則「solved by natural intelligence」（交給自然智慧解決）。少於四個位元組、又沒有外部參照的函式會被排除，而且「the signature file contains no byte from the original libraries, except for the names of the functions」（簽章檔除了函式名稱之外，不含原始函式庫的任何位元組）。

`signatures_from_object()` 從 `ledger-arm64-O2.o` 與 `main-arm64-O2.o` 建出這種簽章，就像 FLAIR 從一個函式庫的目的檔建出簽章一樣。每一筆 `relocation_info` 紀錄涵蓋一個四位元組的字組，那些位元組就成為會變動的位元組。`.pat` 行的配置記載於 rizin 的解析器中，依序是樣式、CRC 長度、CRC16、函式長度、`:0000` 與名稱，以及每個被參照名稱的 `^offset name`：

```text
A00000342800004B890C8052087D091B000DC01AC0035FD6 00 0000 0018 :0000 _percent_change
E8CC8C52C8CCAC72087C289B09FD7FD308FD62930801090B081900511F110071 04 9AAF 003C :0000 _grade ^0000 l_switch.table.grade ^0001 l_switch.table.grade
E8CC8C52C8CCAC72087C289B09FD7FD308FD62930801090B081900511F110071 04 9AAF 0048 :0000 _grade_label ^0000 l_switch.table.grade_label ^0001 l_switch.table.grade_label ^0002 _labels ^0003 _labels
```

`_percent_change` 是 24 個位元組，所以它的樣式就是整個函式，CRC 長度為 0。`_grade` 是 60 個位元組，第一筆重定位在第 36 個位元組，所以 CRC 涵蓋四個位元組。CRC16 是公開的 `.pat` 解析器所使用的那一種：多項式 `0x8408`、初始值 `0xffff`、取補數，然後交換兩個位元組。它對 ASCII 字串「123456789」的值是 `0x6e90`，測試會釘住這個值。

`match_signatures()` 在去除符號建置的每個函式起點上嘗試每個簽章，先比樣式，再比 CRC。在 `-O0`，五個函式全部拿到名稱，沒有任何碰撞。在 `-O2`，上面那兩行發生碰撞。`grade_label` 內嵌了 `grade`，所以這兩個函式共用前 36 個位元組與那四個 CRC 位元組。兩個簽章都在 `0x10000060c` 與 `0x100000740` 相符。尾端把它們分開：在第 44 個位元組，`_grade` 是 `20` 而 `_grade_label` 是 `28`，也就是 `ldr w0, [x9, w8, uxtw #2]` 對上 `ldr x8, [x9, w8, uxtw #3]`，長度則是 60 對上 72。報告記錄了兩次碰撞與決定它們的那個位元組。兩個層級都是五個全部命名。

測試 `test_object_bytes_equal_linked_bytes_outside_relocated_words` 檢查這個前提：每個目的檔函式中每個不會變動的位元組，都等於已連結可執行檔中相同偏移的位元組，所以連結編輯器只改動了被重定位的字組。`_total` 沒有重定位，也完全沒有會變動的位元組。

### 各種工具如何運用同樣的想法

IDA Pro 9.4 隨附各處理器的 FLIRT 簽章，以及用來建立簽章的 `sigmake` 工具；IDA Free 只涵蓋 x86 與 x86-64，並且限非商業用途。Lumina 是一個伺服器，以函式的 md5 作為函式中繼資料的鍵，並略過小於 32 個位元組的函式。Ghidra 12.1.4（Apache-2.0）有 Function ID：一種涵蓋助憶符與定址模式的完整雜湊，「robust against changes due to linking」（對連結造成的變化具有穩健性），以及一種再加入常數運算元的特定雜湊，依每條相符的指令評分，並以父函式與子函式作為平手時的決勝依據；它隨附的資料庫只涵蓋 Visual Studio 的函式庫，你要用自己的二進位檔填入自己的資料庫。Binary Ninja 6.0 Krypton（商業軟體，有 Free 版）使用 WARP（Apache-2.0）：函式 GUID 是對各基本區塊 GUID 取的 UUIDv5，而每個基本區塊 GUID 是在把「all relocatable instructions」（所有可重定位的指令）歸零並丟掉 NOP 之後，對區塊位元組取的 UUIDv5，再以被呼叫者、呼叫者與相鄰函式作為約束。BinDiff 8（Apache-2.0）以固定的步驟順序在兩個二進位檔之間比對函式，從雜湊比對、流程圖 MD 索引到呼叫序列比對，並以相符的邊、區塊、指令與流程圖 MD 索引為相似度加權。Diaphora 3.4.3（AGPL-3.0，僅限 IDA）加入了小質數乘積：每個助憶符對應到一個質數，函式就是這些質數的乘積，是一種與順序無關的多重集合指紋。radare2 6.2.4（LGPL-3.0）有 zignatures（`zg`、`z/`、`zb`），並用 `zfs` 讀取 FLIRT `.sig` 檔；rizin 0.9.1（LGPL-3.0）用 `Fc` 從一個已開啟的二進位檔建立 `.pat` 或 `.sig`，並用 `Fs` 套用它。

IDA 與 Binary Ninja 是閉源軟體，這裡依據它們的文件描述。這台機器上沒有安裝 radare2 與 rizin，它們的指令引用自其手冊與原始碼。實際在這些測試資料上執行過的工具，是 Command Line Tools 裡的 `clang`、`ld`、`llvm-objdump`、`otool`、`nm`、`strip` 與 `dyld_info`，以及透過探測程式執行的 LIEF 1.0.0、pyelftools 0.33 與 pefile 2024.8.26。LIEF 讀得了這裡的每一種格式，包括它從 0.17.0 起就支援的 COFF 目的檔，並在 `ledger_main` 上回報十個綁定與兩個重定基底，正是那十二個修補。pyelftools 只讀得了 ELF 檔。pefile 以 `PEFormatError: 'DOS Header magic not found.'` 拒絕了 `main-x86_64.obj`，但讀得了那個小型映像。

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/40-linking-loading-and-stripped-binaries
python3 code/main.py
npx tsx code/main.ts
```

輸出是一份分成五個部分的 JSON 報告。`elf` 存放兩個目的檔的重定位數量、連結規劃，以及 `tiny-dyn-x86_64` 的動態區段、PLT 與 GOT。`coff` 存放兩個目的檔的區段、重定位、函式與未定義名稱。`pe` 存放 `tiny-x86_64.exe` 的標頭、目錄、匯入、匯出、基底重定位與 IAT 呼叫。`macho` 存放 `ledger_main` 及其樁、鏈式修補、修補列與匯出，`ledger_main_nochain` 的舊式配置、dylib，以及兩份 strip 報告。`identification` 存放標準答案、四種方法及其分數，以及簽章與其碰撞，涵蓋 `-O0` 與 `-O2`。

預期的形狀：

```json
{
  "elf": {"linkPlan": {"pltSymbols": ["puts", "printf"], "sizes": {".plt": 48, ".got.plt": 40, ".rela.plt": 48, ".rela.dyn": 48}, "...": "..."}, "tiny-dyn-x86_64": {"...": "..."}},
  "coff": {"main-x86_64.obj": {"...": "..."}},
  "pe": {"imports": [{"dll": "msvcrt.dll", "iat": "0x2040", "...": "..."}], "...": "..."},
  "macho": {"ledger_main": {"flags": "0x200085", "fixupRows": ["__DATA_CONST __got 0x100004000 bind libledger/_grade", "..."], "...": "..."}, "strip": {"...": "..."}},
  "identification": {"O2": {"methods": {"functionStarts": {"recall": "5/5"}, "prologueSub": {"recall": "1/5"}, "...": "..."}, "correctNames": 5}}
}
```

依照這個順序閱讀 `code/main.py`：

1. `ElfFile` 讀取標頭、區段、兩張符號表與重定位，而 `dynamic_entries()`、`jump_slots()`、`plt_entries()` 與 `plt0()` 讀取已連結的映像。
2. `plan_dynamic_link()` 把表 4.9 與 5.2 節套用到可重定位目的檔的重定位紀錄上。
3. `CoffObject` 讀取檔案標頭、區段表、18 位元組的符號及其輔助紀錄，以及 10 位元組的重定位。
4. `PeImage` 讀取 MS-DOS stub、PE 簽章、選用標頭、資料目錄、區段，以及匯入、匯出與基底重定位目錄，`iat_calls()` 則解碼 `ff 15`。
5. `MachoFile` 讀取載入命令、節區段、`nlist` 紀錄、間接符號表、樁、鏈式修補、匯出字典樹與目的檔重定位。
6. `FunctionFinder` 執行四種起點尋找方法，`score()` 把每一種跟標準答案比較。
7. `signatures_from_object()` 與 `match_signatures()` 建立並套用 FLIRT 形狀的簽章。
8. `parse_*` 函式讀取測試用來比對的擷取工具文字。

更多指令：`python3 code/main.py elf FILE`、`coff FILE`、`pe FILE` 與 `macho FILE` 各印出一份報告。`python3 code/main.py plan OBJECT...` 為任意一組 ELF 目的檔印出連結規劃。`python3 code/main.py functions STRIPPED UNSTRIPPED OBJECT...` 在你自己的另一對建置上為尋找方法與簽章評分。

## 框架應用

對一個你自己建置的程式，依照這個順序使用這些讀取器。

1. 讀取標頭，說出格式與種類：可重定位目的檔、可執行檔，或共享函式庫。讀取器會拒絕它不認識的東西，而那個拒絕本身就是資訊。
2. 列出匯入及其提供者：`DT_NEEDED` 與 `.dynsym`、匯入目錄，或鏈式匯入表與 `LC_LOAD_DYLIB`。對這份清單上任一名稱的每次呼叫，都會離開這個映像。
3. 手動沿著一次呼叫追到它的槽位。寫下呼叫的位元組、樁或 PLT 的位元組、槽位位址、檔案中的字組，以及載入器會在那裡寫入什麼。如果檔案中的字組看起來像垃圾，先把它當成修補解碼，再說它是垃圾。
4. 把符號表跟匯出與函式起點比較。載入器需要的名稱會在 `strip` 之後留存，只有除錯器需要的名稱則不會。說明一個消失的名稱屬於哪一組。
5. 在去除符號的建置上，執行你能執行的尋找方法，並趁你還有未去除符號的雙胞胎版本時，拿它來評分。優先使用連結編輯器寫下的表格，即 `LC_FUNCTION_STARTS`、`.pdata` 或 `.eh_frame`，而不是位元組樣式，再用呼叫目標補足缺口。
6. 從你自己的目的檔建立簽章並套用。記錄每一次碰撞以及把它分開的位元組。被兩個簽章認領的名稱，在尾端或被參照的名稱做出決定之前，都是未知。

把擷取到的工具文字跟檔案放在一起。工具鏈改變時要重新擷取，因為清單改變了，就代表測試資料改變了。

## 互動實驗

### 實驗 A：手動解讀 PLT

在 `code` 目錄下開啟 Python：

```bash
cd phases/13-tools-and-protocols/40-linking-loading-and-stripped-binaries/code
python3 -q
```

執行：

```python
from main import *
elf = load_elf("tiny-dyn-x86_64")
[(e.tag_name, e.text) for e in elf.dynamic_entries()]
elf.plt0()
[(e.symbol, hex(e.address), hex(e.slot), hex(e.slot_initial)) for e in elf.plt_entries()]
[hex(w) for w in elf.got_plt_words()]
```

在每次呼叫之前，先從上面文中的位元組算出答案。接著把 `build_tiny_dyn_elf.py` 裡的 `IMPORTS` 改成三個名稱，重新建置，並在讀取之前預測 `.plt`、`.got.plt` 與 `.rela.plt` 的新大小。

### 實驗 B：一個鏈式修補

```python
exe = load_macho("ledger_main")
stub = next(s for s in exe.stubs() if s.symbol == "_puts")
stub.lines()
raw = int.from_bytes(exe.read(stub.slot, 8), "little")
hex(raw), raw >> 63, (raw >> 51) & 0xfff, raw & 0xffffff
[(i.index, i.name, i.library) for i in exe.chained_fixups()["imports"]]
```

先在紙上解碼這個綁定字組：綁定位元、以四個位元組為單位的 `next` 欄位、序數。接著讀取再往後八個位元組的字組，確認它就是下一個修補。然後讀取鏈中位於 `0x100004058` 的最後一個字組，解釋為什麼它的 `next` 是零。

### 實驗 C：去除符號後重新連結

在測試資料目錄中，把一個新程式連結到完全去除符號的 dylib：

```bash
cd phases/13-tools-and-protocols/40-linking-loading-and-stripped-binaries/code/fixtures
clang -target arm64-apple-macos -O1 main.c -L. -lledger.stripped -Wl,-rpath,@executable_path -o /tmp/relinked
nm /tmp/relinked | grep ' U '
dyld_info -exports libledger.stripped.dylib
```

即使函式庫的 `LC_SYMTAB` 是空的，連結仍然成功，因為連結編輯器讀取的是匯出字典樹。接著執行 `python3 ../main.py macho libledger.stripped.dylib`，比較 `symtab`、`exports` 與 `functionStarts`。然後改用 `-N` 對靜態建置去除符號，看看 `dyld_info -function_starts` 還印得出什麼。

### 實驗 D：碰撞

```python
from main import *
stripped = load_macho("static-arm64-O2.stripped")
sigs = signatures_from_object(load_macho("ledger-arm64-O2.o"))
[s.pat_line() for s in sigs]
starts = FunctionFinder(stripped).function_starts()
match_signatures(sigs, stripped, starts)
```

閱讀這兩筆碰撞紀錄。接著從 `ledger-arm64-O0.o` 建立簽章，拿它比對 `static-arm64-O0.stripped`，並從 `.pat` 行解釋為什麼 `-O0` 不會發生碰撞。然後把 `PATTERN_LENGTH` 縮短到 16，數一數有多少函式發生碰撞。

## 練習實驗

解碼舊式的綁定表，並加入 PE 尋找器。

要求：

- 把 `ledger_main_nochain` 的 `LC_DYLD_INFO_ONLY` rebase、bind 與 lazy bind 操作碼串流，解碼成帶有節區段、區段、位址、類型與目標的列，並讓它們等於擷取到的 `dyld_info -fixups` 文字中的 21 列。
- 在 `build_tiny_dyn_elf.py` 裡加入一個 `PT_GNU_RELRO` 程式標頭與一個帶 `DF_BIND_NOW` 的 `DT_FLAGS`，把 `.got.plt` 搬進涵蓋範圍，並讓 `llvm-objdump -p` 顯示這個新標頭。在測試資料的 README 中說明，這重現了完整 RELRO 的哪一部分，又有哪一部分只有 glibc 能執行。
- 為 PE32+ 映像寫一個 `.pdata` 讀取器，以及一個使用 `RUNTIME_FUNCTION` 起始位址的函式尋找器。用 `clang -target x86_64-pc-windows-msvc -c`、不加 `-fno-asynchronous-unwind-tables` 建置一個目的檔，讀取它的 `.pdata` 重定位，並指出它的哪些函式是被這張表省略的葉函式。
- 為每個讀取器寫一個與擷取工具文字比較的測試。

成功的標準是：`python3 code/main.py macho ledger_main_nochain` 印出與 `dyld_info` 相同的 21 列修補，小型 ELF 帶有 `llvm-objdump` 會列出的 `PT_GNU_RELRO`，而 `.pdata` 尋找器能命名它做得到的函式，並列出它做不到的葉函式。

## 課程產物

這一課附有 `outputs/skill-linking-loading-and-stripped-binaries.md`。用它把一個你建置的程式轉成：一份附上提供者的匯入清單、一次追到載入器所填槽位的呼叫、一份說明 `strip` 移除了什麼又留下了什麼的陳述，以及一份對去除符號建置中函式起點與名稱的評分還原結果。它要求以未去除符號的雙胞胎版本作為標準答案、每項主張都有擷取的工具清單，並記錄每一次碰撞。

## 驗證成果

執行示範與確定性的測試套件：

```bash
cd phases/13-tools-and-protocols/40-linking-loading-and-stripped-binaries
python3 code/main.py
npx tsx code/main.ts
python3 code/tests/test_main.py
```

驗證應該證明：

- `tiny-dyn-x86_64` 的動態區段與 `llvm-objdump -p` 逐個標籤相符，且 `DT_FLAGS_1` 帶有 `DF_1_PIE`
- 兩筆 `R_X86_64_JUMP_SLOT` 紀錄與 `llvm-objdump -R` 相符，並指名 `puts` 與 `exit`
- PLT0 推入 GOT+8 並透過 GOT+16 跳躍，每個項目讀取自己的槽位並推入自己的索引，每個槽位存放它自己那條 `pushq` 的位址
- 小型 ELF 的區段與程式標頭與 `llvm-objdump -h -p` 相符
- 兩個 ELF 目的檔的重定位紀錄與 `llvm-objdump -r` 相符
- 連結規劃找出兩個 PLT 符號、四次直接呼叫、兩筆相對重定位，以及小型映像的各項大小
- COFF 區段表、37 筆符號紀錄（含輔助紀錄）與重定位與 `llvm-objdump -h -t -r` 相符，且 `/16` 解析為 `.llvm_addrsig`
- `ledger` 的三筆 COFF `REL32` 紀錄位於三個 ELF `PC32` 偏移上
- PE 標頭、`DllCharacteristics` 與資料目錄與 `llvm-objdump -p` 相符
- 匯入目錄、hint/name 項目與 IAT 與 `llvm-objdump` 及 `pefile` 相符，且 IAT 在綁定之前等於查找表
- 匯出目錄與 `DIR64` 基底重定位可以解碼，且被重定位的指標指向字串「linked by hand」
- RVA `0x100b` 的 `ff 15` 解析為 `puts` 的 IAT 槽位
- Mach-O 旗標、19 個載入命令名稱與兩個函式庫與 `otool` 相符
- 七個樁解碼到八個 `__got` 槽位，間接符號表與 `otool -Iv` 相符
- 鏈式修補標頭與 `llvm-objdump --macho --chained-fixups` 相符
- 鏈的走訪重現了 `dyld_info -fixup_chain_details` 的全部十二個原始字組
- 修補列與匯入表與 `dyld_info -fixups` 及 `-imports` 相符
- 匯出字典樹與 dylib 及其去除符號副本的 `dyld_info -exports` 相符
- `nm_lines()` 與可執行檔及其去除符號副本的 `nm -m` 相同
- `strip` 移除了 `_main`、`_fns` 與 `_names`，保留了九個名稱與一個 `radr://5614542` stab，而去除符號的程式印出相同的輸出
- 舊式配置有 `LC_DYLD_INFO_ONLY`、七個延遲指標，以及指向 `__stub_helper` 的重定基底
- arm64 目的檔重定位與 `llvm-objdump -r` 相符
- `LC_FUNCTION_STARTS` 在兩個層級都還原出五個中的五個，並與 `nm` 及 `dyld_info -function_starts` 相同
- `sub sp` 掃描在 `-O0` 找到五個中的五個，在 `-O2` 找到五個中的一個，而 `stp` 堆疊框掃描一個也找不到
- `bl` 目標加上 `LC_MAIN` 進入點還原出五個中的五個
- 簽章在兩個層級都為全部五個函式命名，並記錄了由第 44 個位元組分開的 `grade` 碰撞
- 「123456789」的 CRC16 是 `0x6e90`，而 `main` 中 GOT 載入指令組底下的八個位元組是會變動的位元組
- 目的檔中每個不會變動的位元組都等於連結後的位元組
- 示範與圖表資料回報相同的位址，而網站模組以 ES5 內嵌相同的資料

## 生產環境的失敗模式

| 失敗 | 薄弱的工具回報什麼 | 分析必須證明什麼 |
|---|---|---|
| `bl` 或 `call` 落在一個樁上 | 「呼叫 0x694 上一個沒有名稱的函式」 | 樁的位元組、它載入的槽位，以及該槽位綁定的匯入 |
| 從檔案讀取的 GOT 字組 | 「損壞的指標 0x8010000000000007」 | 第 63 位元是綁定，`next` 是 2，序數 7 是來自函式庫 2 的 `_puts` |
| 目的檔中的 `PLT32` | 「每次呼叫都經過 PLT」 | 已定義的符號被降為直接距離，只有未定義的符號才會有項目 |
| 把部分 RELRO 當成完整 RELRO | 「GOT 是唯讀的」 | 沒有 `-z now` 時，三個保留槽位之後的 `.got.plt` 槽位位於 `PT_GNU_RELRO` 之外 |
| 拿 COFF `REL32` 跟 ELF `PC32` 比較 | 「Windows 建置的重定位不一樣」 | 偏移相同，`-4` 在 ELF 裡存在加數中，在 COFF 裡存在欄位中 |
| 在載入之前讀取 IAT | 「匯入指向字串」 | 在載入器綁定之前，IAT 等於查找表，那些字串是 hint/name 項目 |
| 一個去除符號的 dylib | 「沒有符號，沒有匯出任何東西」 | 匯出字典樹與 `LC_FUNCTION_STARTS` 列出了每一個函式 |
| 對去除符號的可執行檔執行 `nm` | 「一個函式」 | `LC_FUNCTION_STARTS` 用九個位元組列出五個起點 |
| 在 `-O2` 做序言掃描 | 「一個函式」 | 四個葉函式沒有堆疊框，呼叫目標與起點表能找到它們 |
| 兩個函式共用 36 個位元組 | 「grade_label 就是 grade」 | 第 44 個位元組的尾端位元組，以及長度 60 與 72，把碰撞分開 |
| 在別台機器的建置上執行工具 | 這篇文中的數字 | 從你自己的測試資料重新擷取每一份清單 |

## 維運準則

把每一次外部呼叫從呼叫點追到載入器填入的槽位，並在稱它為位址之前，依照格式的定義解碼該槽位中的字組。只有在記錄下載入器仍然需要的東西之後，才去除符號。先從連結編輯器寫下的表格還原函式起點，再去掃描位元組；拿一個帶有符號的雙胞胎版本為每種尋找方法評分；並記錄每一次簽章碰撞以及把它分開的位元組。

## 延伸閱讀

- [System V gABI, chapter 5: Program Loading and Dynamic Linking](https://www.sco.com/developers/gabi/latest/ch5.dynamic.html)
- [System V Application Binary Interface, AMD64 Architecture Processor Supplement: section 5.2 and Table 4.9](https://gitlab.com/x86-psABIs/x86-64-ABI)
- [Drepper, "How To Write Shared Libraries", version 4.1.2](https://akkadia.org/drepper/dsohowto.pdf)
- [Drepper, "ELF Symbol Versioning"](https://akkadia.org/drepper/symbol-versioning)
- [Jelinek, "Little hardening DSOs/executables against exploits", binutils list, 2004-01-06](https://www.sourceware.org/ml/binutils/2004-01/msg00070.html)
- [Taylor, "Linker relro", 2008](https://www.airs.com/blog/archives/189)
- [binutils commit bd7ab16b: PLT32 for calls, 2018-02-13](https://gnu.googlesource.com/binutils-gdb/+/bd7ab16b4537788ad53521c45469a1bdae84ad4a) 與 [LLVM D43383](https://reviews.llvm.org/D43383)
- [GNU Binutils: strip](https://sourceware.org/binutils/docs/binutils/strip.html) 與 [llvm-objcopy](https://llvm.org/docs/CommandGuide/llvm-objcopy.html)
- [Microsoft, PE Format](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format)
- [CALL instruction reference, FF /2](https://www.felixcloutier.com/x86/call)
- [Apple, mach-o/loader.h](https://github.com/apple-oss-distributions/xnu/blob/main/EXTERNAL_HEADERS/mach-o/loader.h) 與 [mach-o/nlist.h](https://github.com/apple-oss-distributions/xnu/blob/main/EXTERNAL_HEADERS/mach-o/nlist.h)
- [Apple dyld, mach-o/fixup-chains.h](https://github.com/apple-oss-distributions/dyld/blob/main/include/mach-o/fixup-chains.h)
- [Apple ld64, stub_arm64.hpp](https://github.com/apple-oss-distributions/ld64/blob/main/src/ld/passes/stubs/stub_arm64.hpp)
- [Xcode 13 release notes: chained fixups](https://developer.apple.com/documentation/xcode-release-notes/xcode-13-release-notes) 與 [WWDC22 session 110362, "Link fast: Improve build and launch times"](https://developer.apple.com/videos/play/wwdc2022/110362/)
- [strip(1)](https://keith.github.io/xcode-man-pages/strip.1.html)、[ld(1)](https://keith.github.io/xcode-man-pages/ld.1.html) 與 [dyld(1)](https://keith.github.io/xcode-man-pages/dyld.1.html)
- [Hex-Rays, IDA F.L.I.R.T. Technology: In-Depth](https://docs.hex-rays.com/core/flirt/concepts/ida-f.l.i.r.t.-technology-in-depth) 與 [Lumina 概覽](https://docs.hex-rays.com/add-ons/lumina/overview)
- [Ghidra Function ID 說明](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Features/FunctionID/src/main/help/help/topics/FunctionID/FunctionID.html) 與 [AARCH64 函式起點樣式](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Processors/AARCH64/data/patterns/AARCH64_LE_patterns.xml)
- [Vector 35, WARP](https://github.com/Vector35/warp) 與 [Binary Ninja WARP 指南](https://docs.binary.ninja/guide/warp.html)
- [BinDiff 手冊](https://www.zynamics.com/bindiff/manual/) 與 [BinDiff 原始碼](https://github.com/google/bindiff)
- [Diaphora](https://github.com/joxeankoret/diaphora)
- [rizin pat.c，.pat 解析器](https://github.com/rizinorg/rizin/blob/dev/librz/sign/pat.c)、[radare2 flirt.c](https://github.com/radareorg/radare2/blob/master/libr/anal/flirt.c) 與 [radare2 手冊：Zignatures](https://book.rada.re/signatures/zignatures.html)
- [Andriesse et al., "An In-Depth Analysis of Disassembly on Full-Scale x86/x64 Binaries" (USENIX Security 2016)](https://www.usenix.org/conference/usenixsecurity16/technical-sessions/presentation/andriesse) 與 [Andriesse, Slowinska, Bos, "Compiler-Agnostic Function Detection in Binaries" (EuroS&P 2017)](https://danielandriesse.com/papers/eurosp-2017.pdf)
- [Bao et al., ByteWeight (USENIX Security 2014)](https://www.usenix.org/conference/usenixsecurity14/technical-sessions/presentation/bao) 與 [Shin, Song, Moazzezi, "Recognizing Functions in Binaries with Neural Networks" (USENIX Security 2015)](https://www.usenix.org/conference/usenixsecurity15/technical-sessions/presentation/shin)
- [LIEF 變更紀錄](https://lief.re/doc/latest/changelog.html)、[pyelftools](https://github.com/eliben/pyelftools) 與 [pefile](https://github.com/erocarrera/pefile)
