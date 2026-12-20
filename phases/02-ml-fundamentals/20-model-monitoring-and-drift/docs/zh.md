# 監控生產環境中的模型：資料漂移與概念漂移

> 部署上線的模型會在沒有任何錯誤訊息的情況下失效。世界逐漸偏離它的訓練資料，它卻照樣持續回傳分數，只有監控能讓這道落差現形。

**類型：** 實作
**程式語言：** Python, TypeScript
**先修單元：** 階段 2 · 09（模型評估）、16（異常偵測）與 19（ML 系統設計）
**時間：** 約 110 分鐘

## 學習目標

- 在四個層次上選擇監控訊號：系統健康、輸入、預測與結果
- 依聯合分布中改變的是哪一部分，區分共變數漂移、先驗漂移與概念漂移
- 從零實作母體穩定性指標（PSI）、雙樣本 Kolmogorov-Smirnov 統計量與卡方檢定
- 比較固定的參考視窗與滑動的目前視窗，並說明視窗大小如何影響雜訊與延遲
- 設計一套警報政策，用效果量、多重檢定校正與持續性規則來限制誤報
- 判斷哪一種漂移需要重新訓練、哪一種需要新標籤，以及哪一種根本不需要處理

## 問題所在

一個付款風險模型以 95% 的準確率上線。兩個月後，一檔行銷活動帶進一批購物籃金額較大的 App 使用者。四個月後，詐欺者改變了手法，過去安全的付款開始變成退單。

在這整段期間，模型服務對每個請求都回傳 HTTP 200。延遲正常，日誌也沒有任何錯誤。第一個出問題的跡象是一份關於退單的財務報告，而那已經是損害發生好幾週之後的事了。

軟體監控檢查的是服務有沒有回應。模型監控檢查的是答案是否仍然正確，以及資料是否仍然看起來像訓練模型時的資料。本課為第二項工作打造統計量、視窗與警報政策。你會在一條注入了兩次變化的合成資料流上執行它們，觀察哪個監控對哪一次變化有反應。

## 核心概念

### 要監控什麼

監控四個層次。前三個提供早期警訊。只有第四個衡量正確性，而它來得晚。

| 層次 | 訊號 | 何時可得 | 它回答的問題 |
|---|---|---|---|
| 系統健康 | p50 與 p99 延遲、錯誤率、吞吐量、記憶體 | 立即 | 服務有回應嗎？ |
| 輸入 | 每個特徵的分布、缺失值比率、結構描述、新類別 | 立即 | 即時資料看起來像訓練資料嗎？ |
| 預測 | 分數分布、正例比率、預設答案所佔比例 | 立即 | 模型的行為跟以前一樣嗎？ |
| 結果 | 準確率、精確率、校準、商業指標 | 標籤延遲之後 | 模型仍然正確嗎？ |

輸入監控是本課的主題，因為它在標籤到達之前就能運作。它有一個限制，示範程式會展示出來：有些變化完全不會動到輸入。

### 三種漂移

把輸入 `x` 與標籤 `y` 的聯合分布用兩種方式寫出來：

```math
P(x, y) = P(x) \cdot P(y \mid x) = P(y) \cdot P(x \mid y)
```

每一種漂移改變的是不同的因子：

| 漂移 | 什麼改變了 | 什麼不變 | 付款範例 | 哪個監控看得到 |
|---|---|---|---|---|
| 共變數漂移 | `P(x)` | `P(y \| x)` | 購物籃金額較大的 App 使用者變多了 | 輸入監控 |
| 先驗漂移 | `P(y)` | `P(x \| y)` | 攻擊期間詐欺率加倍，而詐欺的樣貌不變 | 預測與結果監控 |
| 概念漂移 | `P(y \| x)` | 可以不變 | 同樣的購物籃現在有不同的詐欺風險 | 只有結果監控 |

Gama 等人把 `P(y | x)` 的改變稱為真實概念漂移，把 `P(x)` 改變但 `P(y | x)` 不變的情況稱為虛擬漂移。他們的綜述也依漂移隨時間發生的方式來分類：突然、漸增、漸進，或是一個會再回來的概念。

共變數漂移不一定會造成傷害。如果模型把 `P(y | x)` 學得很好，它對每個輸入仍然是對的。但當流量移到訓練資料很少的區域，或靠近決策邊界的地方時，它還是可能失去準確率。

### 延遲的標籤

結果在預測之後才到達。延遲多久取決於問題本身：

| 問題 | 標籤何時到達 |
|---|---|
| 廣告點擊 | 幾秒 |
| 未來 30 天內的流失 | 30 天 |
| 信用卡詐欺 | 退單出現時，常常是幾週後 |
| 貸款違約 | 幾個月或幾年 |

在延遲期間，你有輸入與預測，但沒有結果。監控輸入與預測，在標籤到達時把它們合併進來，並且只在已標註的部分計算結果指標。示範程式使用 500 個事件的標籤延遲，所以結果監控永遠是往回看 500 個事件。

### 參考視窗與目前視窗

每一個漂移檢定都在比較兩個樣本：

- **參考視窗。** 訓練資料，或是一段你親手檢查過的生產期間。在重新訓練之前它都固定不變。
- **目前視窗。** 最近的事件，可以是最後 `N` 個事件，也可以是最近 `T` 小時。

滑動視窗每次前進的步長小於視窗大小，所以相鄰的視窗會重疊。翻滾視窗每次前進整個視窗大小。視窗大小是一種取捨：小視窗反應快，但會把雜訊當成漂移；大視窗穩定，但回報變化的時間較晚。

季節性會讓天真的視窗失效。在許多產品中，週一的流量跟週六不同。讓參考視窗涵蓋一個完整週期，或拿每個視窗去跟前一個週期中的同一時段比較。

### 母體穩定性指標

PSI 源自信用評分。把參考值切成若干分箱，通常是以參考資料的十分位數切成十個分箱，讓每個分箱各含 10% 的參考資料。計算目前值落在每個分箱的比例，然後把每個分箱的一項加總起來：

```math
\text{PSI} = \sum_{\text{bins}} (\text{current\_share} - \text{reference\_share}) \cdot \ln\left(\frac{\text{current\_share}}{\text{reference\_share}}\right)
```

比例為零的分箱會讓對數變成無限大，所以把每個比例裁切到一個小值，例如 0.0001。PSI 是對稱的，它等於從目前到參考的 KL 散度，加上從參考到目前的 KL 散度。

實務上用固定的區間來解讀 PSI：低於 0.1 算穩定，0.1 到 0.25 是中度偏移，高於 0.25 是顯著偏移。把這些區間當成慣例，而不是檢定。PSI 會隨分箱數增加而變大，隨樣本數增加而變小。在示範程式中，沒有漂移的 500 個事件視窗，得分落在 0.01 到 0.04 之間。

### Kolmogorov-Smirnov 統計量

雙樣本 KS 統計量 `D` 是兩條經驗累積分布函數之間最大的垂直差距：

```math
D = \max_x \left\lvert F_{\text{reference}}(x) - F_{\text{current}}(x) \right\rvert
```

兩個樣本完全相同時 `D` 為 0，完全不重疊時為 1。它不需要分箱。p 值來自 Kolmogorov 分布，有效樣本數為 `n * m / (n + m)`。

樣本很大時，就算差距小到沒人在乎，p 值也會趨近於零。每個視窗有一百萬個事件時，0.02 個標準差的偏移就會「顯著」。把 `D` 本身當成效果量，只在 `D` 與 p 值都通過各自的門檻時才發出警報。

### 類別特徵的卡方檢定

對於類別特徵，例如付款管道，建立一張有兩列（參考、目前）、每個類別一欄的表。每一格的期望次數由列總和與欄總和算出：

```math
\begin{aligned}
\text{expected}[r][c] &= \text{row\_total}[r] \cdot \text{column\_total}[c] / \text{grand\_total} \\
\text{chi2} &= \sum_{\text{cells}} (\text{observed} - \text{expected})^2 / \text{expected}
\end{aligned}
```

對 `k` 個類別，這個檢定有 `k - 1` 個自由度。只出現在目前視窗的類別會貢獻很大的一項，所以這個檢定對新值很敏感。Cramér's V 是效果量。對兩列的表來說，它等於 `chi2 / grand_total` 的平方根。

### 警報門檻與誤報

在什麼都沒改變時，每個檢定都有誤報率 `alpha`。而監控會執行很多個檢定。每小時以 `alpha = 0.05` 檢查 50 個特徵，在什麼都沒改變的情況下，你預期每天會有約 60 次誤報。早在那之前，人們就不會再看警報了。

有四條規則能讓警報率保持有用：

1. **針對多重檢定做校正。** Bonferroni 校正把 `alpha` 除以檢定的數量。示範程式在兩個檢定上使用 0.01 的族系 `alpha`，所以每個檢定用 0.005。
2. **要求效果量。** 只有在 PSI、`D` 或 Cramér's V 也通過門檻時才發出警報。
3. **要求持續性。** 只有在連續 `k` 個漂移視窗之後才發出警報。示範程式使用 `k = 2`。
4. **區分警告與警報。** 警告送到儀表板，警報送給一個人。

示範程式展示了規則 2 的作用。有一個乾淨的視窗，卡方 p 值為 0.0009，低於每個檢定的 `alpha`。它的 Cramér's V 低於 0.1，所以政策只記錄一則警告，而不是警報。

### 重新訓練的觸發條件

重新訓練有三種常見的觸發條件：

- **排程。** 每週或每月重新訓練。這很簡單，但在什麼都沒變時也會重新訓練，有東西變了卻還在等。
- **漂移。** 當重要特徵上的輸入漂移持續高於門檻時重新訓練。
- **表現。** 當結果指標跌到參考值減去容許差之下時重新訓練。

漂移的種類決定了重新訓練能做到什麼：

| 漂移 | 有用的處置 |
|---|---|
| 共變數漂移，準確率穩定 | 通常不需要。持續觀察結果指標。 |
| 共變數漂移進入資料很少的區域 | 用包含那些區域的近期資料重新訓練 |
| 先驗漂移 | 重新校準分數，或移動決策門檻 |
| 概念漂移 | 先蒐集新標籤。用舊標籤重新訓練只會把舊概念再教一次。 |

重新訓練之後，在最近的已標註資料上測試新模型。用系統設計那一課的影子與金絲雀階段把它上線。然後把參考視窗重設為新的訓練資料。

```figure
mlprod-drift-psi
```

## 動手實作

`code/main.py` 的程式碼只用標準函式庫。

### 步驟 1：分位數分箱與 PSI

分箱的邊界是參考資料的十分位數。`bisect_right` 找出每個值所屬的分箱。

```python
def quantile_edges(reference: list[float], bins: int = 10) -> list[float]:
    ordered = sorted(reference)
    n = len(ordered)
    edges = [ordered[min(n - 1, (n * i) // bins)] for i in range(1, bins)]
    return sorted(set(edges))


def psi_from_fractions(expected: list[float], actual: list[float], eps: float = 1e-4) -> float:
    total = 0.0
    for e, a in zip(expected, actual):
        e, a = max(e, eps), max(a, eps)
        total += (a - e) * math.log(a / e)
    return total
```

### 步驟 2：KS 統計量與它的 p 值

同時走過兩個排序好的樣本。在每個相異值上，跳過兩個樣本中該值的所有副本，然後比較兩邊的累積比例。這樣就能正確處理同值的情況。

```python
def ks_statistic(sample_a: list[float], sample_b: list[float]) -> float:
    a, b = sorted(sample_a), sorted(sample_b)
    n, m = len(a), len(b)
    i = j = 0
    d = 0.0
    while i < n and j < m:
        x = min(a[i], b[j])
        while i < n and a[i] <= x:
            i += 1
        while j < m and b[j] <= x:
            j += 1
        d = max(d, abs(i / n - j / m))
    return d
```

p 值使用 Kolmogorov 分布的級數 `2 * sum((-1)^(k-1) * exp(-2 k^2 lambda^2))`，其中 `lambda = sqrt(n * m / (n + m)) * D`。

### 步驟 3：卡方檢定

`chi2_sf` 透過正規化上不完全 gamma 函數計算卡方存活函數。小引數時用級數，大引數時用連分數。`chi_square_test` 建立兩列的表、計算統計量，並回傳 p 值與 Cramér's V。

```python
def chi_square_test(reference_counts: dict[str, int], current_counts: dict[str, int]) -> ChiSquareResult:
    categories = [c for c in sorted(set(reference_counts) | set(current_counts))
                  if reference_counts.get(c, 0) + current_counts.get(c, 0) > 0]
    rows = [[reference_counts.get(c, 0) for c in categories], [current_counts.get(c, 0) for c in categories]]
    row_totals = [sum(r) for r in rows]
    grand = sum(row_totals)
    if len(categories) < 2 or 0 in row_totals:
        return ChiSquareResult(0.0, 0, 1.0, 0.0)
    statistic = 0.0
    for col, _ in enumerate(categories):
        col_total = rows[0][col] + rows[1][col]
        for r in range(2):
            expected = row_totals[r] * col_total / grand
            statistic += (rows[r][col] - expected) ** 2 / expected
    dof = len(categories) - 1
    return ChiSquareResult(statistic, dof, chi2_sf(statistic, dof), math.sqrt(statistic / grand))
```

### 步驟 4：視窗與漂移監控器

`SlidingWindow` 用一個 `deque` 保存最後 `size` 個事件。`DriftMonitor` 只計算一次參考分箱與計數。它的 `check` 方法對每個數值特徵回傳 PSI、`D` 與 KS 的 p 值，對每個類別特徵回傳卡方結果。

### 步驟 5：警報政策

政策把每組指標轉成一個等級，並針對每個訊號計算連續漂移視窗的數量：

```python
def level(self, metrics: dict[str, float]) -> str:
    if "psi" in metrics:
        if metrics["psi"] >= self.psi_drift or (metrics["ks"] >= self.ks_drift and metrics["ks_p"] < self.alpha):
            return "drift"
        return "warn" if metrics["psi"] >= self.psi_warn else "ok"
    if metrics["p"] < self.alpha and metrics["v"] >= self.min_cramers_v:
        return "drift"
    return "warn" if metrics["p"] < self.alpha else "ok"
```

`update` 會在湊滿連續次數的那個視窗回傳 `ALERT`，並在警報之後的第一個乾淨視窗回傳 `resolved`。

### 步驟 6：注入漂移的資料流

資料流有 9000 個付款事件，每個事件帶有 `amount`、`channel` 與詐欺 `label`。它由四個區段構成：

| 事件 | 金額 | 管道組成（app、store、web） | 標籤邊界 | 變化 |
|---|---|---|---|---|
| 0 到 2999 | 平均 100，標準差 20 | 35%、15%、50% | 120 | 參考期間 |
| 3000 到 4999 | 平均 118，標準差 24 | 60%、10%、30% | 120 | 共變數漂移 |
| 5000 到 6499 | 平均 100，標準差 20 | 35%、15%、50% | 120 | 回到正常 |
| 6500 到 8999 | 平均 100，標準差 20 | 35%、15%、50% | 105 | 概念漂移 |

模型是 `amount` 上的一個門檻，在前 2000 個事件上配適。視窗容納 500 個事件，每次前進 250 個。標籤晚 500 個事件到達。

```bash
python3 code/main.py
npx tsx code/main.ts
```

```console
  end    PSI   KS D   chi2 p    acc  levels (amount/channel/accuracy)  events
 3000  0.010  0.041  3.0e-01  0.932  ok/ok/ok
 3250  0.152  0.163  7.6e-06  0.924  drift/warn/ok
 3500  0.463  0.298  2.8e-26  0.936  drift/drift/ok                     ALERT amount
 3750  0.609  0.343  3.5e-35  0.942  drift/drift/ok                     ALERT channel
 ...
 5500  0.026  0.044  2.6e-01  0.898  ok/ok/ok                           resolved amount, resolved channel
 ...
 7250  0.040  0.048  7.1e-01  0.848  ok/ok/drift
 7500  0.022  0.039  6.1e-01  0.778  ok/ok/drift                        ALERT accuracy
```

分三部分來解讀結果：

- **共變數漂移。** 漂移從事件 3000 開始，`amount` 的警報在 3500 跟著出現。準確率維持在 0.89 到 0.95 之間，因為標籤規則沒有改變。
- **恢復。** 輸入在 5000 回到正常，兩個警報都在 5500 解除。
- **概念漂移。** 漂移從 6500 開始，而輸入監控保持安靜，因為輸入沒有改變。準確率從 0.946 掉到 0.76 到 0.79 之間。準確率警報在 7500 出現，比變化晚了 1000 個事件，其中 500 個來自標籤延遲。

## 框架應用

**scipy。** `scipy.stats` 實作了這兩種檢定，統計量跟從零寫的程式碼一致。執行本課不需要 scipy。

```python
from scipy import stats

result = stats.ks_2samp(reference_amounts, current_amounts)
print(result.statistic, result.pvalue)

table = [[1000, 700, 300], [140, 290, 70]]
chi2 = stats.chi2_contingency(table)
print(chi2.statistic, chi2.pvalue, chi2.dof)
```

我們在隨機樣本上拿 `ks_statistic` 與 `chi_square_test` 跟 scipy 1.18.1 比對過。KS 統計量、卡方統計量與卡方 p 值都在浮點數精度內一致。在 200 組隨機樣本配對中，KS 的 p 值與 scipy 的差距最多達 scipy 數值的 18%。最大的差距出現在非常小的 p 值。

差距來自方法的不同。我們的程式碼使用 Kolmogorov 極限分布。`ks_2samp` 預設在兩個樣本都不超過 10,000 個值時使用精確方法。它的漸近模式則使用以四捨五入後的有效樣本數計算的有限樣本分布。只有兩個類別時，`chi2_contingency` 預設會套用 Yates 連續性校正，所以在那種情況下統計量會不同。

**監控函式庫。** 有幾個開源函式庫把這些檢定連同報告與儀表板打包在一起：

- **Evidently** 為每一欄挑選一種漂移檢定。參考資料不超過 1000 列時，它對數值欄位使用 KS 檢定，對類別欄位使用卡方檢定。資料更大時，它使用 Wasserstein 距離與 Jensen-Shannon 散度，門檻為 0.1。PSI 是其他可選方法之一。
- **NannyML** 在標籤到達之前估計模型表現。它的 Confidence-based Performance Estimation（CBPE）使用模型的預測機率，而這些機率必須校準良好。NannyML 的文件說明 CBPE 能處理共變數偏移，但無法應付概念漂移。示範資料流說明了原因：只有標籤揭露了概念漂移。
- **TensorFlow Data Validation** 比較相鄰的資料區段。它對類別特徵使用 L-infinity 距離，對數值特徵使用近似的 Jensen-Shannon 散度。它也會比較訓練資料與服務資料，這部分由特徵儲存那一課講解。

從零寫的程式碼展示了這些工具各自在計算什麼。工具在此之上加入了儲存、排程、儀表板，以及更多的檢定。

至於 LLM 應用，基礎設施階段的 [LLM 可觀測性那一課](../../../17-infrastructure-and-production/13-llm-observability/docs/en.md) 講解了追蹤與評估工具。本課的概念仍然適用於那些系統的輸入與輸出。

## 產出交付

本課產出 `outputs/skill-drift-monitoring.md`。這個技能替新模型規劃監控，並對漂移警報進行分流。它會問：是哪一個層次觸發的？哪一種漂移符合證據？正確的處置是等待、重新校準、蒐集標籤，還是重新訓練？

## 練習

1. 用 200 與 2000 個事件的視窗執行資料流。記錄事件 3000 之前的錯誤警告，以及警報的延遲。
2. 設定 `n_tests=1`、`patience=1` 與 `min_cramers_v=0`。計算 5000 到 6500 這段乾淨期間內的警報數。
3. 加入一個平均值每 100 個事件增加 0.01 的特徵。找出 PSI 與 KS 哪一個訊號先有反應。
4. 在同樣的十分位數分箱上實作 Jensen-Shannon 距離。在每個視窗上拿它跟 PSI 比較。
5. 加入一個監控模型正例預測比率的監控器。解釋它為什麼在概念漂移期間保持安靜。

## 關鍵術語

| 術語 | 大家怎麼說 | 實際上是什麼 |
|------|----------------|----------------------|
| 資料漂移 | 「資料變了」 | 輸入、預測或標籤的分布相對於參考視窗發生的變化 |
| 共變數漂移 | 「新類型的使用者」 | `P(x)` 改變，而 `P(y \| x)` 維持不變 |
| 先驗漂移 | 「正例比以前多」 | `P(y)` 改變，而 `P(x \| y)` 維持不變，也稱為標籤偏移 |
| 概念漂移 | 「遊戲規則變了」 | `P(y \| x)` 改變，所以同樣的輸入現在有不同的正確答案 |
| 參考視窗 | 「基準資料」 | 一個固定的樣本，通常是訓練資料，每個目前視窗都拿來跟它比較 |
| PSI | 「穩定性分數」 | 對各分箱求和的對稱量：（目前比例減參考比例）乘以兩者比值的對數 |
| KS 統計量 | 「KS 檢定」 | 兩條經驗累積分布函數之間的最大差距 |
| Cramér's V | 「類別的效果量」 | 縮放到 0 到 1 範圍的卡方統計量 |
| 標籤延遲 | 「真實答案晚點才來」 | 從預測到其真實結果到達之間的時間 |
| 警報疲勞 | 「被呼叫太多次」 | 因為大部分警報都是誤報，人們開始忽略警報 |

## 延伸閱讀

- [Gama et al., A Survey on Concept Drift Adaptation (ACM Computing Surveys, 2014)](https://research.tue.nl/en/publications/a-survey-on-concept-drift-adaptation)：真實漂移與虛擬漂移、漂移模式，以及調適方法
- [Rabanser, Günnemann, and Lipton, Failing Loudly: An Empirical Study of Methods for Detecting Dataset Shift (NeurIPS 2019)](https://arxiv.org/abs/1810.11953)：用於偵測偏移的雙樣本檢定
- [Lu et al., Learning under Concept Drift: A Review (2020)](https://arxiv.org/abs/2004.05785)：漂移的偵測、理解與調適方法
- [Yurdakul, Statistical Properties of Population Stability Index (Western Michigan University, 2018)](https://scholarworks.wmich.edu/dissertations/3208/)：PSI 隨樣本數與分箱數的變化行為
- [scipy.stats.ks_2samp documentation](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.ks_2samp.html)：雙樣本 KS 檢定的精確與漸近 p 值方法
- [Evidently, How data drift detection works](https://docs.evidentlyai.com/metrics/explainer_drift)：依欄位型別與資料量的預設檢定選擇
- [NannyML, Performance estimation](https://nannyml.readthedocs.io/en/stable/how_it_works/performance_estimation.html)：CBPE 及其假設
