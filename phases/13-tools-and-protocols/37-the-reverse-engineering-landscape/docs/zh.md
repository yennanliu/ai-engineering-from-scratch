# 逆向工程全景：歷史、工具家族，以及反編譯器是怎麼建起來的

> 五個工具讀同一個目的檔，給出四個位址、三種區塊數，以及對同一個 switch 的兩種答案；這一課要建的，就是把誰是誰攤開來看的比對用的測試框架。

**類型：** 實作
**程式語言：** Python, TypeScript, C, x86-64 assembly, Java (one Ghidra script)
**先修單元：** 階段 13 · 32（從零認識 ELF）、階段 13 · 33（反組譯與控制流程）、階段 13 · 34（提升到虛擬碼）
**時間：** 約 150 分鐘

## 學習目標

- 把這個領域的主要工具放上一條從 1973 到 2026 年、標好日期的時間軸，並說出每個工具屬於哪個家族。
- 說出反編譯器的八個階段，以及 Ghidra、Binary Ninja、Hex-Rays、radare2、rizin 與 angr 各自怎麼稱呼每個階段。
- 把一條指令提升成 ESIL、RzIL、P-code 與 VEX，並說明其中哪些會即時寫入旗標、哪些只存一個 thunk。
- 把五個工具的位址化約成同一個 `.text` 位移，並在一個函式上證明這個化約成立。
- 建一個比對用的測試框架，讀取擷取下來的工具輸出，回報它們在指令起點、區塊、邊與函式起點上的一致程度。
- 根據擷取到的證據，指出每個工具在哪裡憑空捏造程式碼、在哪裡漏掉程式碼，或在哪裡停在一個間接跳躍前。

## 問題所在

你請一個代理整理三個逆向工程工具對 `ledger-x86_64-O1.o` 裡的 `grade` 各說了什麼。代理跑了每個工具，讀了三份指令清單，回報說這個函式在一個工具裡位於 `0x08000050`、在另一個是 `0x400010`、在第三個是 `0x100010`。它的結論是：這些工具對函式在哪裡意見不一。

其實這些工具意見一致。這個目的檔是可重定位的，沒有載入位址，所以每個工具各自挑了一個。把每個工具給 `.text` 的位址減掉，每個答案都是 `0x10`。代理之所以比較原始位址，是因為沒有任何東西告訴它，那個位址在每個工具裡代表什麼。

後來同一個代理讀了 `-O0` 版本的 `grade`，回報四個工具分別給出 3、8、8 和 9 個基本區塊。四個數字都是真的。一個工具停在 `jmp rax`。兩個工具透過重定位讀懂了跳躍表。一個工具為了放一個標籤，在跳躍處把區塊切開。一個沒有附上背後原因的區塊數，只是一個沒有主張的數字。

在你信任其中任何一個數字之前，這一課就是你需要的地圖。第 32 到 36 課建了一個解碼器、一個提升器、一份證據紀錄和一次重建。這個系列的後半段，要把它們放到大家實際在用的工具旁邊。為了做到這件事，你需要知道這個領域的歷史、工具分屬哪些家族、每個反編譯器都會跑的那條管線，以及一個能在你自己編譯的目的檔上比對各工具說法的測試框架。

```figure
re-37-field-map
```

## 五十三年，按日期一步步走

這個領域比它大多數的工具都老。以下每個日期，在延伸閱讀裡都有一手來源。

### 1973 到 1991：先有除錯器，再有反組譯器

最早的反編譯論文出自 1973 年。史丹佛的 Hollander 和普渡的 Housel 寫了它們，如今兩篇都主要是透過被引用而為人所知。那個時期真正實用的工具是除錯器。Maranzano 和 Bourne 在 1977 年於貝爾實驗室寫了 `adb` 教學，而這個除錯器在 1979 年隨 UNIX V7 發布。Tim Paterson 的 `DEBUG` 附帶一個 8086 反組譯器，在 1981 年 8 月隨 PC-DOS 1.00 推出。Richard Stallman 的 GDB 在 1986 年開始散布。SoftICE 在 1987 年把核心除錯器放到 DOS 底下。

接著出現的是批次反組譯器。V Communications 在 1988 年推出的 Sourcer，會對一個 DOS 程式跑好幾輪，寫出一份附註解的指令清單。GNU binutils 在 1988 年以沒有編號的快照起步，而 `objdump` 帶著 1990 年的版權標示。Ilfak Guilfanov 在 1991 年 1 月寫下 IDA 的第一行程式碼，並在 1991 年 5 月 20 日以共享軟體的形式釋出 IDA 0.1。

### 1991 到 2009：互動式反組譯器與最早的反編譯器

Cristina Cifuentes 在 1994 年 7 月於 QUT 完成〈Reverse Compilation Techniques〉。她的反編譯器 `dcc` 能把 i80286 的 DOS 程式轉成 C，而她在 1995 年與 Gough 合寫的論文，訂下了之後每個反編譯器都沿用的各個階段。1997 年出現 REC，2002 年出現 Boomerang —— 第一個開源反編譯器，採 BSD 授權。

IDA 在 1996 年成為 DataRescue 的商業產品，1999 年有了外掛 SDK，之後轉到 2005 年成立的 Hex-Rays。Hex-Rays Decompiler 1.0 在 2007 年 9 月 17 日推出。同一年，Mike Van Emmerik 提交了〈Static Single Assignment for Decompilation〉，這篇論文把 SSA 放到反編譯器資料流的中心。Halvar Flake 的〈Structural Comparison of Executable Objects〉（2004）開啟了比對（diffing）這個家族，而 BinDiff 在 2004 年 8 月開賣。

radare 在 2006 年 2 月以一個支援 64 位元位移的鑑識用十六進位編輯器起家。radare2 是它以 LGPL-3.0 授權、模組化重寫的版本，在 2009 年 3 月 7 日首次釋出。

### 2009 到 2019：框架與中間表示

LLDB 在 2010 年 6 月 8 日宣布成為 LLVM 的子專案。BAP，也就是帶著 BIL 中間語言的 Binary Analysis Platform，在 CAV 2011 亮相。Google 在 2011 年 3 月 1 日收購了做出 BinDiff 的 zynamics。Hopper 大約在 2011 年底上架 Mac App Store。Matt Godbolt 在 2012 年開始做 Compiler Explorer，讓 C++ 程式設計師能看到編譯器產生的組合語言。

angr 在 2013 年 8 月寫下第一行程式碼。Phoenix 論文（Schwartz、Lee、Woo、Brumley，USENIX Security 2013）展示了保持語意的結構化，在 8,676 個函式裡只留下 40 個 `goto` 陳述式。DREAM（Yakdan 等人，NDSS 2015）用不依賴樣式的結構化把 `goto` 陳述式消除掉。Vector 35 在 2015 年 1 月 14 日成立，Binary Ninja 在 2016 年 7 月 23 日開賣，帶著它的 Low Level IL 和 Python API。angr 在 2015 年公開釋出，並在 2016 年 8 月的 DARPA Cyber Grand Challenge 拿下第三名。BinDiff 在 2016 年 3 月變成免費。Cutter 1.0 在 2017 年 12 月替 radare2 加上 Qt GUI。2018 年 Guilfanov 在 Recon 發表〈Decompiler internals: microcode〉，這是 Hex-Rays IR 第一次公開的說明。

### 2019 到 2026：開源反編譯器與研究轉向

Ghidra 9.0 由 NSA 在 2019 年 3 月 5 日的 RSA Conference 上以 Apache-2.0 授權釋出，一個月後完整原始碼上了 GitHub。同一年 angr 8.19.2.4 加入了初步的反編譯器。Binary Ninja 2.0 在 2020 年 5 月 20 日推出它的 High Level IL 反編譯器。Rizin 在 2020 年 12 月 8 日宣布成為 radare2 的分支，Cutter 團隊也跟著轉過去。IDA Freeware 7.6 在 2021 年 5 月加入雲端的 x64 反編譯器。

BinDiff 8 在 2023 年 9 月 25 日以 Apache-2.0 開源。SAILR（Basque 等人，USENIX Security 2024）成了 angr 預設的結構化器，它主張只該移除多餘的 `goto` 陳述式，因為 Linux 6.1 的原始碼裡就有 3,754 個。Binary Ninja 4.0 在 2024 年 2 月加入 Free 版，IDA 9.0 加入可無頭使用的 `idalib`。學習式反編譯器的論文從 SLaDe（2023）、LLM4Decompile（2024）一路到 DecompileBench（2025），再加上 2026 年的兩篇研究：一篇談代理輔助的可讀性，一篇談「重新編譯得更多、保留得更少」的反編譯器。

這一課跑的版本，是 2026 年 10 月 14 日當下的最新版：Ghidra 12.1.4（2026 年 9 月 21 日）、radare2 6.2.4（2026 年 10 月 5 日）、rizin 0.9.1（2026 年 6 月 29 日），以及 angr 10.0.3（2026 年 10 月 10 日）。Binary Ninja 6.0「Krypton」（2026 年 9 月 3 日）與 IDA 9.4（2026 年 7 月 13 日）是目前的閉源工具。這一課沒有跑它們。

## 工具家族

一個工具屬於哪個家族，取決於它產出什麼。同一個程式裡，這些家族會互相重疊，而大部分的混淆就是從重疊處開始的。

### 反組譯器

線性掃描從一個程式碼區段的第一個位元組解碼到最後一個。GNU `objdump -d` 和 `llvm-objdump -d` 就是這樣運作，兩者都不建控制流程圖。GNU `objdump` 把符號當成指令邊界，在符號之間掃描。binutils 2.47（2026 年 7 月 26 日）採 GPL-3.0-or-later。LLVM 23.1.3 採 Apache-2.0 加上 LLVM 例外條款。Apple 的 Command Line Tools 附帶的 `llvm-objdump` 標示為「Apple LLVM version 17.0.0」，這一課擷取的就是那一份。

互動式反組譯器從已知的入口點跑遞迴下降，加上找函式起點的啟發式規則，並維護一個資料庫。IDA Pro（處理器模組、自動分析佇列、FLIRT 簽章）、Ghidra（`Disassembler` 加上 Auto Analysis 分析器）、Binary Ninja（先遞迴下降，再對未知區域做線性掃描）、Hopper、radare2 和 rizin（`aa`、`aaa`、`af`），以及作為 GUI 的 Cutter 和 iaito，全都屬於這個家族。Andriesse 等人（USENIX Security 2016）在編譯器產生的二進位檔上量測了其中九個。指令的準確率接近 100%，難的基本功是函式起點，偽陰性率達 20% 以上。

### 反編譯器

商業反編譯器：Hex-Rays Decompiler（從 x86 到 RISC-V 共十二個目標家族）、Binary Ninja 的 HLIL 與它的 Pseudo C 呈現，以及 Hopper 的虛擬碼檢視。開源反編譯器：Ghidra 反編譯器，一個以 Apache-2.0 授權的 C++ 引擎，r2ghidra 和 rz-ghidra 把它當外掛重用，pypcode 則把它當提升器重用；angr 反編譯器，建在 AIL 上、採 SAILR 結構化，以 BSD-2-Clause 授權；用 JavaScript 寫的 r2dec 和 jsdec；以及作為歷史的 Boomerang 和 `dcc`。radare2 也有內建的 `pdc`，也就是「pseudo disassembler output in C-like syntax」。rizin 沒有內建反編譯器。指令 `pdc` 在 rizin 0.9.1 裡不存在，而 `pdg` 需要 rz-ghidra 外掛。

### 除錯器

GDB（1986）與它的 GEF 和 pwndbg 前端、LLDB（2010）、帶 Time Travel Debugging 的 WinDbg（2017）、OllyDbg（2014 年起停止更新）、x64dbg（GPL-3.0，2014）、帶 Python 連接器的 Ghidra Debugger、Binary Ninja 除錯器，以及 radare2 和 rizin 內建的除錯器。第 42 課會在你自己的建置上用到其中兩個。

### 二進位分析框架

angr（VEX IR、符號執行、`CFGFast` 和 `CFGEmulated`、反編譯器）、BAP（BIL、OCaml）、Dyninst、Jakstab 與 ByteWeight，是 Andriesse 點名的幾個框架。Ghidra 透過 PyGhidra、Binary Ninja 透過 `import binaryninja`、IDA 透過 `idalib`，都可以當成函式庫使用。

### 格式與引擎函式庫

LIEF 1.0.0（2026 年 7 月 12 日，Apache-2.0）能剖析 ELF、PE、Mach-O、COFF 以及 Android 的各種格式。CLE，也就是「CLE Loads Everything」，是 angr 的載入器。Capstone 5.0.9（2026 年 5 月 28 日，BSD-3-Clause）負責解碼；Keystone 0.9.2（GPL-2.0）負責組譯；Unicorn 2.1.4（GPL-2.0）負責模擬。radare2 6.2.4 內附 Capstone 5，而 rizin 0.9.1 則把 Capstone、Zydis 與 tree-sitter 收進自己的原始碼樹。

### 比對工具與編譯器端的檢視器

BinDiff 8（Apache-2.0）與它給 IDA Pro、Binary Ninja 和 Ghidra 用的 BinExport 12 外掛；作為 IDA 外掛的 Diaphora 3.4.3（2026 年 10 月 11 日，AGPL-3.0）；`radiff2` 和 `rz-diff`。Compiler Explorer（BSD-2-Clause）顯示編譯器為一段原始碼片段產生的組合語言，這正好是這份清單上其他所有東西的正向方向。第 44 課會用到比對家族。

### 版本、授權，以及這一課實際跑了什麼

| 工具 | 2026-10-14 讀到的版本 | 授權 | 無頭入口 | 這裡有跑 |
|---|---|---|---|---|
| Ghidra | 12.1.4 | Apache-2.0 | `analyzeHeadless`, `pyghidra.start()` | 有，四個目的檔都跑 |
| radare2 | 6.2.4 | LGPL-3.0 | `r2 -qc '<cmds>' file`, `rabin2` | 有 |
| rizin | 0.9.1 | LGPL-3.0 | `rizin -qc '<cmds>' file`, `rz-bin` | 有 |
| angr | 10.0.3 | BSD-2-Clause | Python 裡的 `angr.Project` | 有 |
| llvm-objdump | Apple LLVM 17.0.0 | Apache-2.0 with LLVM exception | `llvm-objdump -d -r` | 有 |
| Binary Ninja | 6.0 "Krypton" | 商業授權；Free 版限非商業用途 | `binaryninja.load()`，需 Commercial、Ultimate 或 headless 授權 | 沒有，只有文件 |
| IDA Pro | 9.4 | 商業訂閱；IDA Free 限非商業的 x86 與 x86-64 | `idat`, `ida -A -S`, `idalib` | 沒有，只有文件 |
| Hopper | 6.6.0 | 商業授權，永久 | 沒有文件記載 | 沒有，只有文件 |
| Cutter | 2.5.0 | GPL-3.0 | 架在 rizin 上的 GUI | 沒有 |

Binary Ninja 的 Free 版只能反編譯 x86、x86-64、ARMv7 和 AArch64，而且沒有 API。IDA Free 沒有 IDAPython、沒有 SDK、也沒有 `idalib`，它的反編譯器在雲端執行。這一課裡關於這兩個工具的每一句話，都來自它們的文件與發布說明，圖中也把它們標成「未執行」。

## 反編譯器管線，一個階段一個階段看

Cifuentes 在 1994 年替這些階段命名：語法分析、語意分析、中間碼產生、控制流程圖產生、資料流分析、控制流程分析，以及程式碼產生。她把它們分成三塊：依賴機器的前端、與機器和語言都無關的中段，以及依賴語言的後端。此後每個反編譯器都保留這個形狀，只是把各部分改了名字。下表列出這一課用的八個階段，以及每個工具給它們的名稱。圖中呈現的是同一張表，工具欄位可以切換選擇。

| 階段 | Ghidra | Binary Ninja | Hex-Rays / IDA | radare2 | rizin | angr |
|---|---|---|---|---|---|---|
| 載入器 | `ElfLoader`, `MachoLoader`, `PeLoader`；`.ldefs` 挑選語言 | `BinaryView`, `BinaryViewType` | 載入器模組（`LDSC`） | RBin（`rabin2`） | RzBin（`rz-bin`） | CLE（`cle.Loader`, `main_object`） |
| 反組譯 | `Disassembler`；SLEIGH `.slaspec` 編譯成 `.sla`；分析器「Disassemble Entry Points」、「Function Start Search」 | 架構外掛；先 Recursive Descent，再進入線性掃描階段 | 處理器模組（`ana.cpp`, `emu.cpp`, `out.cpp`）；自動分析佇列；FLIRT | RArch 外掛產出 `RAnalOp`；`aa`, `aaa`, `af` | RzAnalysis 外掛；`aa`, `aaa`, `af` | Capstone 區塊；`CFGFast` 函式起點搜尋 |
| CFG 復原 | 「Generate Basic Blocks and the CFG」；`BlockGraph`；「Decompiler Switch Analysis」 | `Function`, `BasicBlock`；「Control Flow Graph (CFG) Analysis」階段 | `mbl_graph_t`，在 `MMAT_LOCOPT` 就緒 | `afb`, `agf`, `aab` | `afb`, `agf`, `aab`（Nucleus） | `CFGFast`, `CFGEmulated`；`kb.functions`；IRSB |
| 提升 | 「Generate Raw P-code」；位於 `ram`、`register`、`const`、`unique` 的 Varnode | Lifted IL、LLIL、Mapped MLIL、MLIL | microcode（`minsn_t`, `mop_t`）；`MMAT_GENERATED` | ESIL（`asm.esil`, `ae`） | RzIL（`aoi`, `aez`） | VEX（`pyvex.lift`, IRSB），再到 AIL |
| SSA | `Heritage`, `ActionHeritage`；`MULTIEQUAL`, `INDIRECT` | LLIL SSA、MLIL SSA、HLIL SSA；`HLIL_VAR_PHI` | 沒有具名的 SSA；在 `MMAT_GLBOPT1` 到 `3` 做 use-def 資料流 | 沒有；ESIL 是為模擬而設計 | 沒有；RzIL 是為模擬而設計 | `_stage_transform_to_ssa_level0` 與 `level1`；`SeqNodeDephication` |
| 資料流與型別 | `ActionDeadCode`, `ActionInferTypes`, `Rule` 池；原型來自 `.cspec` | MLIL 常數傳播、變數與型別；`analyzeReturns` | 「Transform microcode」；`MMAT_CALLS`, `MMAT_GLBOPT`, `MMAT_LVARS`；TIL | `afv`, `afc`, `aaft`；ESIL 模擬 | `afv`, `afc`, `aft` | `CallingConventionAnalysis`, `VariableRecoveryFast`, `Typehoon` |
| 結構化 | `CollapseStructure`；`BlockIf`, `BlockWhileDo`, `BlockSwitch`, `BlockGoto` | `HLIL_IF`, `HLIL_WHILE`, `HLIL_SWITCH`；位於 `root` 的 AST | 「Generate ctree」；結構分析；goto 區域 | `pdc`；`pdd`（r2dec）；`pdg`（r2ghidra） | `pdg`（rz-ghidra）；jsdec | `RegionIdentifier`；`RecursiveStructurer` 搭配 `SAILRStructurer` |
| 輸出 | 「Emit Final C Tokens」；`PrintC`, `ActionNameVars`, `ActionSetCasts` | HLIL 呈現；Pseudo C、Pseudo Rust、Pseudo Python | 「Beautify ctree; Print ctree」；`cfunc_t` | `pdc`、`pdd`、`pdg` 的文字 | `pdg` 文字 | `CStructuredCodeGenerator`；`codegen.text` |

### 載入器

載入器剖析容器、映射區段，並讀取符號與重定位。在可重定位目的檔裡，所有東西都還沒有位址，所以載入器會自己挑一個。radare2 和 rizin 把檔案映射在 `0x08000000`，因為該區段從檔案位移 `0x40` 開始，`.text` 就落在 `0x08000040`。CLE 把 `.text` 放在 `0x400000`。Ghidra 的 `ElfLoader` 把它放在 `0x100000`。`llvm-objdump` 印的是區段位移，完全沒有基底。

各個載入器處理重定位的方式也不同。Ghidra 在匯入時處理它們，CLE 則套用它們。radare2 在開啟目的檔時會印出一則提示：重定位沒有被套用，設定 `bin.relocs.apply=true` 可以改變這點。載入器怎麼處理重定位，決定了之後每個階段能看到什麼；你會在下面 `-O0` 的跳躍表裡碰到這個效應。

### 反組譯

第 33 課把兩種方法都建過了。表裡除了 `llvm-objdump` 以外的每個工具，都先跑遞迴下降，再加上函式起點的搜尋。Binary Ninja 的文件依序列出各階段：Recursive Descent、Call Target Analysis、CFG Analysis（「linear disassembly of the unknown regions」），以及 Tail Call Analysis。Ghidra 依優先順序執行它的分析器，「Disassemble Entry Points」和「Function Start Search」排在前面。IDA 維護多個自動分析佇列，每個都有優先順序，並用 FLIRT 簽章辨認函式庫程式碼。angr 的 `CFGFast` 在文件裡記載了四種函式起點來源：符號、序言掃描、呼叫目標，以及對剩下位元組的完整掃描。最後這一種來源，就是 angr 在填充位元組上捏造出函式的地方。

### CFG 復原

每個工具切區塊的方式都和第 33 課一樣，只有一個你會量到的差異。angr 在 `call` 處結束一個區塊，因為它的 IRSB 是單一入口、多個出口的區塊，而呼叫就是一個出口。Ghidra、radare2 和 rizin 則會穿過呼叫繼續走。在 `-O0` 的 `grade_label` 上（它會呼叫 `grade`），angr 回報 2 個區塊，其他三個回報 1 個。指令是一樣的。

### 提升

Binary Ninja 把提升定義為「translating from a lower level language to an intermediate language considered higher」。各種 IR 的差別在於它們的用途。P-code 和 VEX 是為分析與反編譯而設計的。ESIL 和 RzIL 是為模擬而設計的，兩者都沒有 SSA 階段。Hex-Rays microcode 一開始是有 72 個操作碼、類似 RISC 的程式碼，然後從 `MMAT_GENERATED` 一路經過各個成熟度等級到 `MMAT_LVARS`。Binary Ninja 先提升成 Lifted IL，再在 LLIL 裡把旗標折疊成條件，而 MLIL「translates registers and memory accesses into variables」。下一節會把其中四種 IR 放在同一條指令上並排比較。

### SSA

Van Emmerik 的論文列出 SSA 能帶給反編譯器什麼：運算式傳播、不必假設 ABI 就能辨認參數與回傳值、保存分析、把型別分析當成稀疏的資料流問題來做，以及分析間接跳躍與間接呼叫。Ghidra 把它的 SSA 建構稱為 `Heritage`，並加了兩種只存在於圖中的運算：代表 phi 的 `MULTIEQUAL`，以及代表副作用的 `INDIRECT`。Binary Ninja 在每一層 IL 都提供 SSA 形式。angr 在 `Clinic` 裡有兩個 SSA 階段。Hex-Rays 沒有替某個 SSA 形式命名，而是在它的全域最佳化階段做 use-def 資料流。ESIL 和 RzIL 則都沒有。

### 資料流與型別

Ghidra 的主要化簡迴圈會反覆執行「Eliminate Dead Code」、「Propagate Local Types」與「Perform Term Rewriting」，直到沒有東西再改變為止，其中的改寫由一個 `Rule` 物件池完成。Hex-Rays 轉換 microcode，在 `MMAT_CALLS` 偵測呼叫參數，並在 `MMAT_LVARS` 配置區域變數。angr 執行 `CallingConventionAnalysis`、`VariableRecoveryFast` 和 `Typehoon`，最後這個是 Noonan、Loginov 與 Cok 的多型型別推論的實作。第 41 課講的就是這個階段。

### 結構化

Ghidra 的 `CollapseStructure` 會搜尋符合某種結構的子圖，把它摺疊成一個節點；卡住的時候就移除一條邊，並把它標成未結構化。Hex-Rays 把 CFG 化約成 `if`、`while`、`do` 和 `switch`，剩下的留作 goto 區域。angr 找出單一入口、單一出口的區域，預設用 `SAILRStructurer` 把它們結構化，`PhoenixStructurer` 和 `DreamStructurer` 則是替代選項。第 34 課親手寫過一個結構化器。

### 輸出

Ghidra 在 `ActionNameVars` 與 `ActionSetCasts` 之後，透過 `PrintC` 搭配 Oppen 美化排版器輸出 C 詞元。Hex-Rays 先美化再印出 ctree。Binary Ninja 把 HLIL 呈現成 Pseudo C、Pseudo Rust 或 Pseudo Python。angr 回傳 `codegen.text`。radare2 印出 `pdc`、`pdd` 或 `pdg`。

## 一條指令，四種 IR

拿 `48 83 ec 10`，也就是 `subq $0x10, %rsp`。用第 33 課的規則在紙上解碼它。

1. `48` 是 `W = 1` 的 REX。運算元是 64 位元。
2. `83` 是帶 8 位元立即值的 group-1 算術操作碼。由 ModRM 的 reg 欄位決定運算。
3. `ec` 是 ModRM `11 101 100`。`mod = 11` 是暫存器形式。`reg = 101` 是 `/5`，也就是 `sub`。`r/m = 100` 是 `%rsp`。
4. `10` 是立即值 16。

四個提升器拿到了這四個位元組。素材裡存著確切的指令與完整的文字。

radare2 6.2.4 的 ESIL 是一個以逗號分隔、共 30 個記號的字串：

```text
16,0x8000000000000000,-,!,16,rsp,-=,63,$o,^,of,:=,63,$s,sf,:=,$z,zf,:=,$p,pf,:=,64,$b,cf,:=,4,$b,af,:=
```

它是一台堆疊機。`16,rsp,-=` 就地相減。接著每個旗標都用一個內部運算子寫入：`$o` 溢位、`$s` 正負號、`$z` 零、`$p` 同位、`$b` 借位。

rizin 0.9.1 的 RzIL 是一個帶 14 個 `set` 效果的 S 運算式：

```text
(seq (set op1 (var rsp)) (set op2 (bv 64 0x10)) (set sub (- (var op1) (var op2))) (set rsp (var sub))
     (set _result (var sub)) (set pf (! (lsb (let _val (cast 8 false (var _result)) ...))))
     (set zf (is_zero (var _result))) (set sf (msb (var _result))) ... (set cf (|| ...)) (set of (|| ...)) (set af (|| ...)))
```

每個旗標都是一個建在位元向量上的布林運算式。光是同位旗標就是一個四層的 `let`。

透過 pypcode 4.0.1、取自 SLEIGH 規格 `x86:LE:64:default` 的 P-code，在 `IMARK` 之後是九個運算：

```text
CF = RSP < 0x10
OF = sborrow(RSP, 0x10)
RSP = RSP - 0x10
SF = RSP s< 0x0
ZF = RSP == 0x0
unique[58300:8] = RSP & 0xff
unique[58400:1] = popcount(unique[58300:8])
unique[58500:1] = unique[58400:1] & 0x1
PF = unique[58500:1] == 0x0
```

這是一連串暫存器傳送，暫存值放在 `unique` 空間裡。旗標在這條指令當下就即時算好，而且 `CF` 和 `OF` 是在減法覆寫 `RSP` 之前就算出來的。

pyvex 10.0.3 的 VEX 在 `IMark` 之後是七個陳述式：

```text
t2 = GET:I64(offset=48)
t0 = Sub64(t2,0x0000000000000010)
PUT(offset=144) = 0x0000000000000008
PUT(offset=152) = t2
PUT(offset=160) = 0x0000000000000010
PUT(offset=168) = 0x0000000000000000
PUT(offset=48) = t0
```

完全沒有旗標出現。VEX 用暫存器在 guest state 裡的位移來命名暫存器，位移 48 是 `rsp`。位移 144 到 168 是 `cc_op`、`cc_dep1`、`cc_dep2` 和 `cc_ndep`。提升器存下的是運算代碼 8（也就是 64 位元減法）以及兩個運算元。之後某個讀取旗標的分支，會從這個 thunk 把旗標算出來。這就是為什麼測試框架報告裡 `pcode.writesFlags` 是 true、`vex.computesFlags` 是 false，也是為什麼 VEX 是四者中最短的。

同樣四個提升器處理 `48 63 c7`，也就是 `movslq %edi, %rax`（`-O1` 版 `grade` 的第一條指令），得到 5 個 ESIL 記號（`32,edi,~,rax,=`）、1 個 RzIL `set`、1 個 P-code 運算（`RAX = sext(EDI)`），以及 4 個 VEX 陳述式。沒有任何提升器寫入旗標，因為這條指令本來就沒有旗標。透過無頭腳本擷取到的 Ghidra 自己對這條指令的指令清單，把同一個運算印成 `(register, 0x0, 8) INT_SEXT (register, 0x38, 4)`：暫存器位移 0 是 `RAX`，位移 `0x38` 是 `RDI`，大小分別是 8 和 4 個位元組。

`83 f9 04`，也就是 `grade` 邊界檢查裡的 `cmpl $0x4, %ecx`，得到 30 個 ESIL 記號、13 個 RzIL `set` 效果、10 個 P-code 運算，以及 7 個 VEX 陳述式，其中 `cc_op` 為 7，也就是 32 位元減法。沒有任何東西寫入 `%ecx`。你會在 VEX 裡碰到的兩種減法寬度，32 位元是 7、64 位元是 8，而你要建的轉譯器會帶著這張表。

## 同一個函式，四種位址基底

在測試框架能比較任何東西之前，它得先跟自己對好一個函式到底在哪裡。親手把 `ledger-x86_64-O1.o` 裡 `grade` 的算術做一遍。

| 工具 | `.text` 的位址 | `grade` 的位址 | 位移 |
|---|---|---|---|
| `llvm-objdump` | `0x0` | `0x10` | `0x10 - 0x0 = 0x10` |
| radare2, rizin | `0x08000040` | `0x08000050` | `0x08000050 - 0x08000040 = 0x10` |
| angr | `0x400000` | `0x400010` | `0x400010 - 0x400000 = 0x10` |
| Ghidra | `0x100000` | `0x100010` | `0x100010 - 0x100000 = 0x10` |

符號表說 `grade` 位於 `.text + 0x10`，大小 46。一旦拿掉基底，每個工具都一致。測試框架從每份擷取中讀出基底：radare2 和 rizin 用 `iSj`，angr 的擷取用 `.text` 區段的項目，Ghidra 的擷取用 `.text` 記憶體區塊，線性掃描則是零。測試 `test_every_tool_places_grade_at_offset_0x10_from_its_own_base` 把這個事實固定下來。

## 工具在哪裡一致、在哪裡分歧

`code/main.py` 裡的測試框架讀取擷取檔、化約每個位址，然後比較。以下是它回報的數字，測試也逐一斷言了它們。

### 一致的情況：-O1 的 ledger

四個函式，線性掃描共 56 條指令，其中 54 條在符號範圍內，2 條在填充位元組裡。每個工具在每個函式回報的指令起點都相同：9、14、13 和 18。四個建圖的工具回報 3、3、5、4 個區塊與 2、3、5、4 條邊，而且 radare2、rizin、angr 和 Ghidra 的邊集合一對一完全相同。`total` 的五個區塊和五條邊，就是第 33 課親手畫出來的那些。

唯一的差異在填充位元組。函式之間那 3 個位元組（`grade` 之後的 `66 90`、`total` 之後的 `90`）被線性掃描解碼了，因為它沒有理由停下來；angr 也解碼了它們，並建立了沒有符號的 `sub_40003e` 和 `sub_40005f`。radare2、rizin 和 Ghidra 一個都沒有認領。

### 向量化的情況：-O2 的 ledger

`total` 在四個建圖工具裡都是 41 條指令、10 個區塊、13 條邊。第 33 課的 SSE2 迴圈和純量餘數迴圈，在每個工具裡都切得一模一樣。angr 又在填充位元組上多加了兩個函式。

### 跳躍表：-O0 的 grade

工具在這裡分歧，而這個分歧正是這一課的重點。

| 工具 | 區塊 | 邊 | 擷取內容怎麼說 |
|---|---|---|---|
| radare2 | 3 | 2 | `0x62` 的區塊沒有後繼；位元組 `0x76` 到 `0x9a` 從未被走到；少了 8 個指令起點 |
| rizin | 8 | 11 | `0x62` 的區塊帶著一個 `switch_op`，有 5 個 case 和 4 個不同目標 |
| angr | 8 | 7 | case 區塊存在，而 `0x62` 的轉移指向一個無法解析的目標節點 |
| Ghidra | 9 | 12 | `0x74` 的 `switchD` 標籤把區塊切開；四條 `COMPUTED_JUMP` 流向 `0x76`、`0x7f`、`0x88`、`0x91` |

四個工具只要走到那裡，解碼出的都是同樣的 33 條指令。radare2 停在 `jmp rax`，留下 36 個位元組沒有認領，測試框架把那個範圍標為漏掉的程式碼。rizin 和 Ghidra 找到了第 33 課從 `.rela.rodata` 的五筆重定位讀出的四個不同目標。angr 在 `grade` 裡列出了 case 區塊，卻仍然沒有從跳躍區塊連到它們的邊；它的擷取把 `0x62` 的轉移記成指向一個無法解析的目標節點，而它的反編譯器印出一個計算式的 `goto`。同樣的控制流程，Ghidra 比 rizin 多一個區塊和一條邊，因為它的 switch 分析在 `jmp rax` 上放了一個標籤，而它的區塊模型會在標籤處開始一個新區塊。

第 33 課的圖有 8 個區塊和 11 條邊。rizin 與它完全相符。重點是要看出：9、11、7 和 2 並不是對「找到多少程式碼」的四次量測。它們是對同一個問題的四個答案：一個工具沿著一次間接跳躍追了多遠，以及它選擇在哪裡切開。

### 程式碼裡的資料：sweep-trap

`lookup` 有 24 個位元組，在 `0x10` 處有 4 個表格位元組 `31 c0 90 48`。線性掃描在那個範圍回報了 8 個指令起點。測試框架列出它跟多數意見的差異：在 `0x10`、`0x12` 和 `0x13` 多出起點，而在 `0x14` 少了一個起點。那就是第 33 課的 `addq $0x1, %rax`，只是被提早了一個位元組。radare2、rizin 和 Ghidra 回報 6 個起點、2 個區塊、1 條邊，並讓 `0x10` 到 `0x14` 保持未認領。angr 對 `lookup` 回報同樣的 2 個區塊和 1 條邊，接著卻在表格位元組上捏造出 `sub_400010`：在一個 4 位元組的區塊裡有 2 條指令，區塊結束在 `0x14`，也就是 `lookup` 第二個區塊開始的地方，所以位於 `0x13` 的 REX 位元組不屬於任何指令。測試框架對這個目的檔的最後一項發現是：沒有任何建圖工具解碼 `0x10` 到 `0x14`，所以這些位元組雖然位於函式內，卻是資料。

### 依工具列出的捏造與遺漏

在四個目的檔裡，測試框架點名了 9 個 angr 在沒有符號的情況下捏造出的函式，每一個都位於填充位元組或那個陷阱表格上。它點名了一個 radare2 漏掉的範圍，也就是 `-O0` 版 `grade` 的 36 個 case 位元組。它點名了 9 個被線性掃描解碼、卻沒有任何建圖工具當成程式碼的範圍：八段填充間隙加上那個陷阱表格。它沒有點名任何工具漏掉任何函式。

## 三個反編譯器看 grade

在擷取的工具裡，有三個會為 `-O1` 的 `grade` 輸出類 C 的文字。原始碼是帶五個 case 的 `switch (score / 10)`，被編譯成一個邊界檢查加上一張回傳值表。

Ghidra 12.1.4：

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

angr 10.0.3：

```c
extern unsigned int g_4000b4[4];

unsigned int grade(int a0)
{
    unsigned int v1;  // ecx
    unsigned int v2;  // eax

    v1 = (unsigned int)((long long)(a0 * 1717986919) >> 0x22) + (unsigned int)(a0 * 1717986919 >> 63) - 6;
    v2 = 0;
    if (v1 <= 4)
        v2 = g_4000b4[v1];
    return v2;
}
```

radare2 6.2.4，`pdc`：

```c
void sym.grade (int64_t arg1) {
    rax = edi
    rax = rax * 0x66666667
    rcx = rax
    rcx >>= 0x22
    rax >>>= 0x3f
    ecx += eax
    ecx += 0xfffffffa
    eax = 0
    v = ecx - 4
    if (((unsigned) v) <= 0) {
        eax = ecx
        rcx = rip
        eax = dword [rcx + rax*4]
    }
    return
}
```

拿管線來對照閱讀這三份。Ghidra 的項改寫把乘以 `0x66666667` 再右移 34 位的運算折回 `param_1 / 10`，這就是第 34 課的慣用寫法。angr 提升了同樣的位元組，卻把算術留成 `a0 * 1717986919 >> 0x22`。radare2 的 `pdc` 是 ESIL 模擬加上虛擬語法：只有暫存器名稱，沒有變數、沒有型別，而邊界檢查在一次無號減法之後被印成 `<= 0`。Ghidra 透過 `DAT_001000b4` 為表格載入加上型別；angr 宣告了 `g_4000b4[4]`，四個元素，而原始碼有五個。Ghidra 和 angr 都沒有復原出 case 的列舉，因為在 `-O1` 時，位元組裡已經沒有 switch 了。在 `-O0`，跳躍表還在，Ghidra 印出帶 case 6 到 10 和一個 default 的 `switch(param_1 / 10)`，而 angr 印出一個計算式的 `goto`。

rizin 沒有自己的反編譯器，擷取也記下了 `pdc` 在那裡不存在。Binary Ninja 的 HLIL 和 Hex-Rays 的 ctree，是這一課沒辦法擷取的兩種輸出。

## 動手實作

執行示範：

```bash
cd phases/13-tools-and-protocols/37-the-reverse-engineering-landscape
python3 code/main.py
npx tsx code/main.ts
```

輸出是一份 JSON 報告。它一開頭是擷取當時記下的工具版本，以及你機器上有哪些工具（可能全都沒有）。接著，對四個目的檔中的每一個，它給出符號範圍、填充間隙、每個工具用的基底、每個工具找到或捏造的函式起點，以及對每個函式的指令起點一致程度、區塊數、邊數，還有每個工具缺了哪些邊。最後是每個工具的位元組帳目、工具自己的註記、一串用白話句子寫成的發現，以及 IR 區段：轉譯器對三條指令的輸出，旁邊列著在擷取到的提升結果上量到的數量。

預期的形狀：

```json
{
  "captureTools": {"llvm-objdump": "Apple LLVM version 17.0.0", "radare2": "radare2 6.2.4 ...", "rizin": "rizin 0.9.1 ...", "angr": "10.0.3", "ghidra": "12.1.4"},
  "localTools": {"radare2": "absent", "...": "..."},
  "fixtures": {
    "ledger-x86_64-O0.o": {
      "bases": {"llvm-objdump": "0x0", "radare2": "0x8000040", "angr": "0x400000", "ghidra": "0x100000", "...": "..."},
      "functions": {"grade": {"blocks": {"radare2": 3, "rizin": 8, "angr": 8, "ghidra": 9}, "edges": {"radare2": 2, "rizin": 11, "angr": 7, "ghidra": 12}, "...": "..."}},
      "findings": ["radare2 never reaches bytes 0x76-0x9a inside grade that the other graph builders decode", "..."]
    }
  },
  "ir": {"translator": [{"text": "subq $0x10, %rsp", "flags": {"pcodeLike": "eager", "vexLike": "thunk"}, "...": "..."}], "observed": {"...": "..."}}
}
```

依這個順序閱讀 `code/main.py`：

1. `read_text_symbols()` 讀取區段標頭與 `.text` 的 `STT_FUNC` 符號。符號表是測試框架唯一的基準事實，`TextSection.gaps()` 則由它推導出填充位元組。
2. `parse_objdump()`、`parse_r2_family()`、`parse_angr()` 和 `parse_ghidra()` 各自把一份擷取變成一個 `ToolView`：一個基底、以位移對應長度表示的指令，以及每個函式一個 `FunctionView`，內含區塊、邊和任何反編譯出的文字。每個剖析器只懂一個工具的詞彙，其他一概不知。
3. `majority()` 和 `ranges()` 是每次比較都會用到的兩個輔助函式。
4. `function_report()` 先拿指令起點跟建圖工具的多數意見比，再比區塊數，再比邊集合，並列出每個工具缺了什麼。
5. `byte_report()` 把每個位元組歸類為符號內的程式碼、填充、未認領、捏造或遺漏，並點名符號內沒有任何建圖工具解碼的位元組。
6. `findings()` 把這些變成句子，`compare()` 則為每個目的檔組出一份報告。
7. `decode_small()`、`to_pcode_like()` 和 `to_vex_like()` 是轉譯器：三種暫存器形式的編碼，一種即時風格、一種 thunk 風格。
8. `observed_ir()` 量測擷取到的提升結果，`figure_data()` 則組出時間軸、階段表，以及圖中呈現的證據。

另外還有三個指令。`python3 code/main.py compare FIXTURE.o` 印出一個目的檔的報告。`python3 code/main.py ir 4883ec10` 印出轉譯器對一條指令的兩種形式。`python3 code/main.py figure-data` 印出嵌在圖裡的資料。

這些擷取是由 `code/fixtures/capture_tools.py` 一次做好的，它把每個指令與版本記在 `captures.json` 裡。測試框架和測試從不啟動任何工具。如果你有這些工具，可以執行擷取腳本來更新檔案，並閱讀 fixtures 的 README 了解它需要的環境。

## 框架應用

在一個新的目的檔上，依這個順序使用測試框架。

1. 自己建出目的檔，並保留編譯指令。在打開任何工具之前先讀它的符號表，這樣你就知道有幾個函式、填充位元組在哪裡。
2. 用無頭模式把每個工具各擷取一次。把原始輸出和確切的指令存在目的檔旁邊。一個你沒辦法重讀的分歧，不算是發現。
3. 檢查基底。挑一個函式，確認每個工具在減掉自己的 `.text` 位址之後，都把它放在同一個位移。如果有一個不是，就停下來，查清楚那個工具載入了什麼。
4. 先比較指令起點。如果建圖工具在這裡就不一致，那接下來的比較談的是解碼，而不是分析。
5. 比較區塊和邊，並在評斷一個數量之前先讀每個工具的註記。一個 `switch_op`、一個 `COMPUTED_JUMP`，或一個無法解析的目標節點，能解釋大部分的差異。
6. 替位元組記帳。被某個工具認領的填充位元組，是啟發式規則在作用。被某個工具留下的符號位元組，是一次中途停下的走訪。沒有任何建圖工具認領的符號位元組，是資料。
7. 寫下你沒有執行哪些工具。來自文件的描述很有用，但它跟擷取是不同種類的證據。

## 互動實驗

### 實驗 A：一個函式，四個基底

在 `code` 目錄下打開 Python：

```bash
cd phases/13-tools-and-protocols/37-the-reverse-engineering-landscape/code
python3 -q
```

執行：

```python
from main import *
views = load_views("ledger-x86_64-O1.o")
{tool: hex(view.base) for tool, view in views.items()}
{tool: hex(view.functions["grade"].start + view.base) for tool, view in views.items()}
```

在執行第二行之前，先寫下四個原始位址，再跟這一課的表格核對。然後把 `grade` 換成 `grade_label`，親手算出它在 Ghidra 裡的位置。

### 實驗 B：從四個角度看跳躍表

```python
report = compare("ledger-x86_64-O0.o")
report["functions"]["grade"]["blocks"]
report["functions"]["grade"]["edgesMissingPerTool"]["radare2"]
report["notes"]["rizin"]
report["notes"]["ghidra"]
report["bytes"]["radare2"]["misses"]
```

數一數 radare2 缺了幾條邊，並把每一條對應到第 33 課 `-O0` 指令清單中的一行。接著讀 Ghidra 的註記，並在 Ghidra 的擷取裡找到 `switchD` 標籤。

### 實驗 C：即時旗標對上 thunk

```python
translate("48 83 ec 10")["pcodeLike"]
translate("48 83 ec 10")["vexLike"]
translate("83 f9 04")["vexLike"]
{row["name"]: (row["pcode"]["ops"], row["vex"]["statements"]) for row in observed_ir()["instructions"]}
```

在兩份輸出裡找到 `cc_op` 常數，並解釋為什麼一個是 8、另一個是 7。接著試試 `translate("48 01 c8")`，讀一讀那個 `TranslateError`。

### 實驗 D：五個工具底下的陷阱

```python
report = compare("sweep-trap.o")
report["functions"]["lookup"]["instructionStarts"]
report["bytes"]["dataInsideSymbols"]
report["functionStarts"]["angr"]
```

在紙上把位元組 `31 c0 90 48 83 c0 01` 依線性掃描的方式解碼一次，再依遞迴下降在 `jmp` 之後的方式解碼一次。把你的兩份指令清單，對應到測試框架回報的多出與缺少的起點。

## 練習實驗

加入第五份擷取，並擴充測試框架。

要求：

- 挑一個這一課沒擷取、而你能在自己機器上執行的工具：GNU `objdump`、LIEF 搭配 Capstone、手動匯出的 Binary Ninja Free 工作階段，或換一組分析器的 Ghidra。在四個目的檔上擷取它的輸出，並把確切的指令和版本記在 `captures.json`。
- 寫一個剖析器，把擷取變成一個 `ToolView`，內含該工具的基底、指令、函式，以及（工具有的話）區塊和邊。
- 把這個工具加進 `TOOLS`；如果它會建圖，也加進 `DESCENT_TOOLS`。執行示範，讀一讀多數集合有什麼變化。
- 寫一個測試斷言這個工具在 `ledger-x86_64-O1.o` 上的區塊數，再寫一個測試斷言它怎麼處理陷阱表格。
- 替這一課寫一段話，用該工具自己的用語說明它把載入器、反組譯器和 CFG 叫做什麼。

成功的標準是：`python3 code/main.py` 在 `captureTools` 裡回報這個新工具，`ledger-x86_64-O1.o` 裡的每個函式都維持 `allDescentToolsAgree` 為 true，而 `sweep-trap.o` 的發現說明了新工具如何處理位元組 `0x10` 到 `0x14`。

## 課程產物

這一課附有 `outputs/skill-the-reverse-engineering-landscape.md`。用它在一個你自己建出的目的檔上跑好幾個工具，把它們的位址化約到同一個基底，並逐函式回報它們在指令起點、區塊和邊上哪裡一致，以及每個工具捏造或漏掉了哪些位元組。它要求擷取必須記錄指令與版本、符號表必須從檔案讀取，並且要聲明哪些工具只根據文件描述。

## 驗證成果

執行示範與決定性的測試套件：

```bash
cd phases/13-tools-and-protocols/37-the-reverse-engineering-landscape
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover -s code/tests -v
```

驗證應該證明：

- ELF 讀取器在 `ledger-x86_64-O1.o` 裡找到四個函式符號，大小為 16、46、31 和 63，以及兩段填充間隙
- 四個目的檔的線性掃描擷取分別有 86、56、84 和 11 條指令
- radare2 和 rizin 在 `ledger-x86_64-O1.o` 上回報相同的指令、區塊和邊，而只有 radare2 有 `pdc` 文字
- angr 把 `sub_40003e` 和 `sub_40005f` 標成沒有符號的函式
- Ghidra 對 `total` 的區塊就是第 33 課的五個區塊，而它的呼叫流程不算圖的邊
- 拿掉基底之後，每個工具都把 `grade` 放在位移 `0x10`
- 在 `ledger-x86_64-O1.o` 的每個函式裡，每個工具對每個指令起點都一致
- 四個建圖工具在那裡回報 3、3、5、4 個區塊和 2、3、5、4 條邊，邊集合完全相同
- `-O2` 的 `total` 在每個建圖工具裡都有 10 個區塊和 13 條邊
- `-O0` 的 `grade` 在 radare2、rizin、angr 和 Ghidra 裡分別有 3、8、8、9 個區塊與 2、11、7、12 條邊，原因寫在每個工具的註記裡
- `-O0` 的 `grade_label` 在每個工具裡都是一個區塊，除了 angr，它在呼叫處結束區塊
- angr 在每段填充間隙各捏造一個函式，再加上陷阱表格上的一個，其他工具都沒有捏造或漏掉任何函式
- 在陷阱上，線性掃描多出起點 `0x10`、`0x12`、`0x13`，少了 `0x14`，而沒有任何建圖工具解碼 `0x10` 到 `0x14`
- 發現中點名了 radare2 漏掉的範圍，以及 angr 捏造的每一個函式
- 清單檔為全部 21 個擷取檔記錄了版本和指令
- 三個工具反編譯了 `grade`，而只有 Ghidra 把除法慣用寫法折疊回來
- 轉譯器在一種風格裡即時寫入 CF、OF、SF、ZF、PF，在另一種風格裡寫入 `cc_op` thunk；`cmp` 不寫入任何暫存器，`movslq` 不寫入任何旗標
- 轉譯器拒絕記憶體形式、其他操作碼、多餘的 REX 位元，以及錯誤的長度
- 轉譯器的 `cc_op` 數值 8 和 7，與擷取到的 VEX 中的數值相同
- 擷取到的提升結果，對三條指令分別給出 9、1、10 個 P-code 運算與 7、4、7 個 VEX 陳述式
- 時間軸從 1973 依序排到 2026，管線有八個階段、六個工具，每一格都有名稱，而兩個閉源工具被標成未執行
- 互動圖嵌入的資料與測試框架產生的資料相同

## 生產環境的失敗模式

| 失敗 | 薄弱的報告怎麼說 | 測試框架必須證明什麼 |
|---|---|---|
| 來自不同工具的原始位址 | 「這些工具對 grade 在哪裡意見不一」 | 拿掉各自的基底後只剩一個位移，並在一個函式上核對過 |
| 把區塊數當成找到多少程式碼的量測 | 「Ghidra 找到最多程式碼」 | 指令起點相同，多出來的區塊由一個標籤解釋 |
| 把一個工具當成預言機 | 「objdump 顯示表格位元組是指令」 | 那是線性掃描；三個建圖工具都沒有認領那些位元組 |
| 把填充位元組上的函式算成新發現 | 「angr 多找到七個函式」 | 每一個都位於填充間隙或資料上，而且都沒有符號 |
| 把中途停下的走訪報成死碼 | 「四個 case 區塊無法到達」 | 36 個位元組被一個工具漏掉，被三個工具走到 |
| 不看註記就比較邊數 | 「rizin 和 Ghidra 對 grade 意見不一」 | 相同的四個計算目標，只多了一次在標籤處的切分 |
| 把反編譯器的算術當成程式本身 | 「這個函式乘以 1717986919」 | 第 34 課的慣用寫法，被一個工具折疊回來、另一個沒有 |
| 把閉源工具描述得像是有執行過 | 「Binary Ninja 回報五個區塊」 | 圖和表都把它標成只有文件 |
| 沒附指令的擷取 | 「我們跑過 radare2 了」 | 每個檔案都附版本、指令與日期的清單檔 |
| 把沒有旗標的 IR 讀成有損的提升 | 「VEX 把旗標丟掉了」 | `cc_op`、`cc_dep1`、`cc_dep2` 裡的 thunk，會在分支處求值 |

## 維運準則

每個工具都附上指令與版本擷取一次，把每個位址化約到同一個基底，先比指令起點再比區塊、先比區塊再比邊。把每個位元組歸類為已認領、填充、資料或遺漏。在評斷一個工具的數量之前，先讀它自己的註記，並說明哪些工具你只是讀過文件。

## 延伸閱讀

- [Cifuentes, "Reverse Compilation Techniques", PhD thesis, QUT (1994)](https://eprints.qut.edu.au/36820/)
- [Cifuentes and Gough, "Decompilation of Binary Programs", Software: Practice and Experience (1995)](https://doi.org/10.1002/spe.4380250706)
- [Van Emmerik, "Static Single Assignment for Decompilation", PhD thesis, University of Queensland (2007)](https://espace.library.uq.edu.au/view/UQ:158682)
- [Schwartz, Lee, Woo, Brumley, "Native x86 Decompilation Using Semantics-Preserving Structural Analysis and Iterative Control-Flow Structuring" (USENIX Security 2013)](https://www.usenix.org/conference/usenixsecurity13/technical-sessions/presentation/schwartz)
- [Yakdan et al., "No More Gotos" (NDSS 2015)](https://www.ndss-symposium.org/ndss2015/ndss-2015-programme/no-more-gotos-decompilation-using-pattern-independent-control-flow-structuring-and-semantics/)
- [Basque et al., "Ahoy SAILR! There is No Need to DREAM of C" (USENIX Security 2024)](https://www.usenix.org/conference/usenixsecurity24/presentation/basque)
- [Andriesse et al., "An In-Depth Analysis of Disassembly on Full-Scale x86/x64 Binaries" (USENIX Security 2016)](https://www.usenix.org/conference/usenixsecurity16/technical-sessions/presentation/andriesse)
- [Flake, "Structural Comparison of Executable Objects" (DIMVA 2004)](https://dl.gi.de/items/7f573931-cb51-49ef-a12c-0452a9fb0ea4)
- [Maranzano and Bourne, "A Tutorial Introduction to ADB", Bell Labs (1977)](http://squoze.net/UNIX/v7/files/doc/18_adb.pdf)
- [Stallman, KTH lecture on GDB entering distribution (30 October 1986)](https://www.gnu.org/philosophy/stallman-kth.html)
- [Hex-Rays, "IDA: celebrating 30 years of binary analysis innovation"](https://hex-rays.com/blog/ida-celebrating-30-years-of-binary-analysis-innovation)
- [Guilfanov, "Decompiler internals: microcode", Recon Brussels 2018 (slides)](https://www.recon.cx/2018/brussels/resources/slides/RECON-BRX-2018-Decompiler-internals-microcode.pdf)
- [Hex-Rays, microcode view and maturity levels](https://docs.hex-rays.com/core/decompiler/how-tos/microcode-view)
- [Hex-Rays, IDA 9.4 release notes](https://docs.hex-rays.com/release-notes/9_4)
- [Hex-Rays, IDA Free](https://hex-rays.com/ida-free)
- [Ghidra releases (12.1.4)](https://github.com/NationalSecurityAgency/ghidra/releases)
- [Ghidra P-code reference](https://github.com/NationalSecurityAgency/ghidra/blob/master/GhidraDocs/languages/html/pcoderef.html)
- [Ghidra decompiler source, main work flow and Action classes](https://github.com/NationalSecurityAgency/ghidra/tree/master/Ghidra/Features/Decompiler/src/decompile/cpp)
- [Ghidra analyzeHeadless README](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/RuntimeScripts/support/analyzeHeadlessREADME.md)
- [Binary Ninja, BNIL overview](https://docs.binary.ninja/dev/bnil-overview.html)
- [Binary Ninja, "Architecture Agnostic Function Detection in Binaries" (2017)](https://binary.ninja/2017/11/06/architecture-agnostic-function-detection-in-binaries.html)
- [Binary Ninja, batch processing and headless licences](https://docs.binary.ninja/dev/batch.html)
- [Binary Ninja 6.0 "Krypton" release post](https://binary.ninja/2026/09/03/binary-ninja-6.0-krypton.html)
- [Binary Ninja Free](https://binary.ninja/free/)
- [radare2 book, ESIL](https://book.rada.re/emulation/esil.html)
- [radare2 book, decompilers](https://book.rada.re/arch/decompile.html)
- [radare2 releases (6.2.4)](https://github.com/radareorg/radare2/releases)
- [rizin, RzIL design notes](https://github.com/rizinorg/rizin/blob/dev/doc/rzil.md)
- [rizin releases (0.9.1)](https://github.com/rizinorg/rizin/releases)
- [Announcing Rizin (8 December 2020)](https://rizin.re/posts/announcing-rizin/)
- [Cutter releases (2.5.0)](https://github.com/rizinorg/cutter/releases)
- [angr documentation, CFG recovery](https://docs.angr.io/en/latest/analyses/cfg.html)
- [angr documentation, the decompiler and its analysis passes](https://docs.angr.io/en/latest/analyses/decompiler.html)
- [angr documentation, intermediate representation (VEX)](https://docs.angr.io/en/latest/advanced-topics/ir.html)
- [angr on PyPI (10.0.3)](https://pypi.org/project/angr/)
- [pypcode on PyPI](https://pypi.org/project/pypcode/)
- [llvm-objdump command guide](https://llvm.org/docs/CommandGuide/llvm-objdump.html)
- [GNU objdump manual](https://sourceware.org/binutils/docs/binutils/objdump.html)
- [LIEF documentation](https://lief.re/doc/stable/index.html)
- [Capstone releases](https://github.com/capstone-engine/capstone/releases)
- [BinDiff releases (v8, open source)](https://github.com/google/bindiff/releases/tag/v8)
- [Diaphora](https://github.com/joxeankoret/diaphora)
- [Hopper Disassembler downloads](https://www.hopperapp.com/download.html)
- [Compiler Explorer](https://github.com/compiler-explorer/compiler-explorer)
- [LLDB announced as an LLVM subproject (2010)](https://blog.llvm.org/2010/06/new-lldb-debugger.html)
- [Boomerang decompiler](https://boomerang.sourceforge.net/)
- [Tan et al., "LLM4Decompile" (EMNLP 2024)](https://aclanthology.org/2024.emnlp-main.203/)
- [Gao et al., "DecompileBench" (Findings of ACL 2025)](https://aclanthology.org/2025.findings-acl.1194/)
- [Liu, Raff, Micinski, "When LLM Decompilers Recompile More and Preserve Less" (2026)](https://arxiv.org/abs/2609.05370)
