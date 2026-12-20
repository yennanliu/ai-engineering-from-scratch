# Janus-Pro：統一多模態模型的解耦編碼器

> 統一多模態模型有一道躲不掉的張力。理解要的是語意特徵 —— SigLIP 或 DINOv2 那種富含概念層級資訊的輸出向量。生成要的是利於重建的編碼 —— 能組回清晰像素的 VQ 詞元。這兩個目標在單一編碼器裡並不相容。Janus（DeepSeek，2024 年 10 月）與 Janus-Pro（DeepSeek，2025 年 1 月）主張，解法就是別再硬撐了：把兩個編碼器解耦。任務之間共享 Transformer 主體，但理解走 SigLIP、生成走 VQ 分詞器。在 70 億參數下，Janus-Pro 在 GenEval 上勝過 DALL-E 3，同時在 MMMU 上追平 LLaVA。這一課會讀，為什麼一個編碼器辦不到的事，兩個編碼器就辦得到。

**類型：** 實作
**程式語言：** Python, TypeScript (stdlib, dual-encoder routing + shared-body signal)
**先修單元：** 階段 12 · 13（Transfusion）、階段 12 · 14（Show-o）
**時間：** 約 120 分鐘

## 學習目標

- 說明為什麼單一個共享編碼器，必然會在理解或生成其中一邊的品質上妥協。
- 描述 Janus-Pro 的路由方式：理解時輸入端走 SigLIP 特徵，生成時輸入與輸出兩端都走 VQ 詞元。
- 追一遍那套資料規模擴展，看它如何讓 Janus-Pro 成功、而 Janus 沒能成功。
- 比較解耦式（Janus-Pro）、耦合連續式（Transfusion）與耦合離散式（Show-o）三種架構。

## 問題所在

統一模型在理解與生成之間共享一個 Transformer 主體。先前的嘗試（Chameleon、Show-o、Transfusion）在兩個方向上都只用一個視覺分詞器。而這個分詞器是一種妥協：

- 為重建（生成）最佳化：VQ-VAE 抓得到細粒度的像素細節，但產出的詞元語意連貫性很弱。
- 為語意（理解）最佳化：SigLIP 的嵌入會把「貓」的影像聚到「貓」這個詞元附近，卻無法支撐良好的重建。

Show-o 與 Transfusion 為此付出的代價，是其中一個方向明顯的品質稅。Janus-Pro 問：既然這兩項任務的需求不同，為什麼要硬性規定只能用一個分詞器？

## 核心概念

### 解耦的視覺編碼

Janus-Pro 的架構把兩個編碼器分開：

- 理解路徑。輸入影像 → SigLIP-SO400m → 兩層 MLP → Transformer 主體。
- 生成路徑。輸入影像（若要以既有影像為條件）→ VQ 分詞器 → 詞元 ID → Transformer 主體。
- 輸出生成。Transformer 預測出的影像詞元 → VQ 解碼器 → 像素。

Transformer 主體是共享的。主體之上與之下的一切，都是任務專屬的。

輸入靠提示詞格式來消除歧義：`<understand>` 標籤導向 SigLIP；`<generate>` 導向 VQ。或者由任務隱式決定路由。

### 這為什麼有效

理解的損失拿到的是 SigLIP 特徵，而 CLIP 式的預訓練已經把它調校得適合語意相似度。模型的感知基準分數因此勝過 Show-o／Transfusion，因為輸入特徵更適合這項任務。

生成的損失拿到的是 VQ 詞元，而分詞器已經把它調校得適合重建。影像品質因此勝過 Show-o，因為 VQ 編碼能乾淨地組回像素。

共享的 Transformer 主體看到兩種輸入分布（SigLIP 與 VQ），並學會與兩者共事。主張是：只要資料夠多、參數夠多，主體就吸收得了這種切換。

### 資料規模 —— Janus 對 Janus-Pro

Janus（原版，arXiv 2410.13848）引入了解耦，但規模不大（13 億參數、資料有限）。Janus-Pro（arXiv 2501.17811）擴大了規模：

- 70 億參數（相對於 13 億）。
- 第 1 階段（對齊）用 9000 萬組影像—文字配對，從 7200 萬提高上來。
- 第 2 階段（統一）用 7200 萬組，從 2600 萬提高上來。
- 第 3 階段新增 20 萬筆影像生成的指令樣本。

結果是：Janus-Pro-7B 在 MMMU 上追平 LLaVA（60.3 對約 58），在 GenEval 上勝過 DALL-E 3（0.80 對 0.67）。一個開放模型，在統一光譜的兩端都有競爭力。

### JanusFlow —— 修正流變體

JanusFlow（arXiv 2411.07975）把 VQ 生成路徑換成修正流生成路徑（連續的）。切分於是變成「理解用 SigLIP + 生成用修正流」。品質天花板又往上抬。架構仍然是「解耦編碼器、共享主體」。

### 共享主體的職責

Transformer 主體處理的是一條統一序列，但輸入有兩種分布。它的職責是：

- 理解時：吃 SigLIP 特徵 + 文字詞元 → 自迴歸地吐出文字。
- 生成時：吃文字詞元 +（選配的）影像 VQ 詞元 → 自迴歸地吐出影像 VQ 詞元。

主體的每個區塊都沒有模態專屬的權重。它就是你在 Qwen 或 Llama 裡會看到的那種文字式 Transformer，外加兩個輸入 adapter。

有趣的是，這意味著 Janus-Pro 的主體可以從一個預訓練好的 LLM 初始化。Janus-Pro 確實是從 DeepSeek-MoE-7B 初始化的。這個選擇很要緊：那個 LLM 貢獻了推理能力，而純粹從零訓練的統一模型很難達到那個水準。

### 與 InternVL-U 的對照

InternVL-U（見單元 12.10）是 2026 年的後續版本。它結合了：

- 原生多模態預訓練（InternVL3 骨幹）。
- 解耦編碼器路由（SigLIP 進，VQ + 擴散 head 出）。
- 統一的理解 + 生成 + 編輯。

InternVL-U 把 Janus-Pro 的架構選擇，收編進一個更大的框架裡。解耦編碼器這個想法，如今已是大規模統一模型的預設。

### 限制

解耦編碼器增加了架構的複雜度。兩個分詞器要訓練、兩條輸入路徑要維護、兩套失敗模式。對不需要生成的產品來說，Janus-Pro 是過度設計 —— 挑一個 LLaVA 家族的理解模型就好。

對不需要理解的產品來說，Janus-Pro 則是資格過剩 —— 挑一個 Stable Diffusion 3／Flux 模型就好。

至於兩者都需要的產品，Janus-Pro 如今就是那個作為參考的開放架構。

```figure
l5-janus-decouple
```

## 框架應用

`code/main.py` 模擬了 Janus-Pro 的路由：

- 兩個模擬編碼器：類 SigLIP（產出 256 維語意向量）與類 VQ（產出整數編碼）。
- 一個提示詞路由器，依任務標籤挑選編碼器。
- 一個共享主體（替身），不管詞元序列是哪個編碼器產出的都照樣處理。
- 一個從第 1 階段（對齊）切換到第 3 階段（指令微調）的加權取樣排程。

印出三個範例各自的路由路徑：影像問答、T2I、影像編輯。

## 產出交付

這一課產出 `outputs/skill-decoupled-encoder-picker.md`。給定一個想要在接近前沿品質下統一生成與理解的產品，它會在 Janus-Pro、JanusFlow 與 InternVL-U 之間做出選擇，並給出具體的資料規模建議。

## 練習

1. Janus-Pro-7B 在 GenEval 上勝過 DALL-E 3。說明為什麼一個 70 億參數的開放模型能在生成上追平前沿的專有模型，卻在理解上追不上。

2. 實作一個路由函式：給定提示詞文字，把它分類為 `understand` 或 `generate`。像「描述一下然後畫出來」這種模稜兩可的提示詞，你要怎麼處理？

3. JanusFlow 把 VQ 路徑換成了修正流。Transformer 主體現在輸出什麼？損失又有什麼改變？

4. 提出第四項任務，讓 Janus-Pro 的架構只要再多一個解耦編碼器就能處理。例如：影像分割（DINO 風格）、深度（MiDaS 風格）。

5. 讀 Janus-Pro 第 4.2 節關於資料規模的部分。相對於 Janus，哪一個資料階段對 T2I 品質的提升貢獻最大？

## 關鍵術語

| 術語 | 大家怎麼說 | 實際上是什麼 |
|------|-----------------|------------------------|
| 解耦編碼 | 「兩個視覺編碼器」 | 每個方向各有一個分詞器或編碼器：理解用語意的，生成用重建的 |
| 共享主體 | 「一個 Transformer」 | 單一 Transformer 處理任一編碼器的輸出；沒有模態專屬的權重 |
| 理解用 SigLIP | 「語意特徵」 | CLIP 家族的視覺塔，提供豐富的概念特徵，但重建能力差 |
| 生成用 VQ | 「重建編碼」 | 能乾淨解碼回像素的向量量化詞元 |
| JanusFlow | 「修正流變體」 | 把 VQ 換成連續流匹配生成 head 的 Janus-Pro |
| 路由標籤 | 「任務標籤」 | 用來挑選輸入編碼器的提示詞標記（`<understand>`／`<generate>`） |

## 延伸閱讀

- [Wu et al. — Janus (arXiv:2410.13848)](https://arxiv.org/abs/2410.13848)
- [Chen et al. — Janus-Pro (arXiv:2501.17811)](https://arxiv.org/abs/2501.17811)
- [Ma et al. — JanusFlow (arXiv:2411.07975)](https://arxiv.org/abs/2411.07975)
- [InternVL-U (arXiv:2603.09877)](https://arxiv.org/abs/2603.09877)
- [Dong et al. — DreamLLM (arXiv:2309.11499)](https://arxiv.org/abs/2309.11499)
