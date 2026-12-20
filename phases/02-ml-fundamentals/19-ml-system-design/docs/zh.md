# ML 系統設計：從問題到部署上線的模型

> 模型只是系統的一部分。設計決定了模型預測什麼、誰根據它採取行動、要花多少錢，以及它失效時會發生什麼事。

**類型：** 實作
**程式語言：** Python, TypeScript
**先修單元：** 階段 2 · 09（模型評估）與 13（ML 管線）
**時間：** 約 110 分鐘

## 學習目標

- 把商業問題框定成 ML 任務：要有一個預測、一個使用該預測的決策，以及規則為什麼不夠用的理由
- 區分離線、線上、商業與護欄指標，並把每個模型都拿去跟簡單基準與啟發式基準比較
- 從流量數字估算批次推論與線上推論每天的成本、延遲與資料陳舊程度
- 選擇一種上線模式（影子、金絲雀、A/B 測試），並為每一種失效模式訂出安全預設
- 辨認出回饋迴圈：模型改變了用來訓練下一版模型的資料
- 撰寫一份 ML 設計文件，並依固定的檢查清單替它評分

## 問題所在

一家訂閱制公司要「一個流失模型」。資料科學家訓練了一個梯度提升分類器，回報 AUC 為 0.91。三個月後，沒有人在用它。

原因跟演算法毫無關係。沒有人決定分數要觸發什麼行動。分數每週才送達一次，但留存團隊每天都在打電話給客戶。標籤來自一張取消紀錄表，而那張表同時存了取消原因，所以有一個特徵直接包含了答案。也沒有人拿模型去跟客服團隊早就在用的規則比較：凡是閒置兩週的人就打電話過去。

這些失敗全都發生在訓練開始之前。它們是設計上的失敗，而一份一頁的設計文件會逐一追問。本課教的就是這份文件裡的各項決策。你會打造一套工具：為批次與線上服務估價、拿模型跟它的基準比較，以及依檢查清單替設計文件評分。

## 核心概念

### 從商業目標到 ML 任務

商業目標不是 ML 任務。你要用四個問題把它轉成 ML 任務：

1. 模型到底預測什麼？針對哪一種實體（使用者、付款、門市、商品）？
2. 哪一個決策會用到這個預測？由誰或由什麼來做這個決策？
3. 什麼時候需要這個預測？在那個時間點有哪些資料存在？
4. 你要怎麼知道決策真的變好了？

| 商業目標 | 預測 | 使用它的決策 | ML 任務 |
|---|---|---|---|
| 降低流失 | 使用者在未來 30 天內取消的機率 | 每晚對前 5% 的人寄送挽留優惠 | 二元分類 |
| 減少詐欺損失 | 一筆付款是詐欺的機率 | 在 100 ms 內核准、送審或封鎖 | 二元分類 |
| 讓貨架保持有貨 | 下週每家門市每天的銷售量 | 每家門市的訂貨數量 | 預測 |
| 顯示相關商品 | 一組（使用者, 商品）配對的相關性分數 | 動態消息中商品的排序 | 排序 |

第二欄最需要小心。「預測流失」沒有講清楚時間範圍、實體與行動。「預測這個使用者是否會在未來 30 天內取消，好讓今晚的工作挑出該寄優惠給誰」則把三者都確定了。

### 什麼時候不該用 ML

Google 的《Rules of Machine Learning》第 1 條說：不要害怕在沒有機器學習的情況下推出產品。機器學習需要資料，而一個簡單的啟發式做法往往就能讓你走完一部分的路。以下情況不要用 ML：

- 一條簡短的規則就能達成目標，而且一直都是對的。規則在執行、測試與解釋上都更便宜。
- 你沒有標籤，也沒有實際可行的方式蒐集標籤。
- 沒有人會根據預測採取行動，所以預測變得更好也改變不了什麼。
- 預測當下存在的資料裡並不包含訊號。
- 錯一次都不能接受，而且沒有人能檢查輸出。
- 建置與營運這套系統的成本，高於更好的決策所帶來的價值。

當規則變得又長又脆弱時，ML 才開始划算。同一份指南的第 3 條偏好用 ML 取代複雜的啟發式規則，因為學習出來的模型更容易更新與維護。

### 三個層次的指標

衡量一個 ML 系統要看三個層次，外加一組限制條件：

| 層次 | 什麼時候能衡量 | 流失範例 |
|---|---|---|
| 離線指標 | 上線前，在保留的過往資料上 | 優惠門檻下的 F1、前 5% 的精確率 |
| 線上指標 | 上線期間，在即時流量上 | 優惠接受率、被評分的使用者比例、分數分布 |
| 商業指標 | 上線數週後，透過實驗 | 實驗組相對於保留組的 30 天流失率 |
| 護欄指標 | 隨時 | 每挽留一位使用者的優惠成本、取消訂閱率、p99 延遲 |

```mermaid
flowchart LR
    A[Offline metric<br/>held-out data] --> B[Online metric<br/>live traffic]
    B --> C[Business metric<br/>experiment result]
    G[Guardrails<br/>must not get worse] -.-> B
    G -.-> C
```

這些層次常常互相矛盾。離線指標是替過往資料評分，而過去並沒有你的模型。線上指標取決於人們對決策的反應。商業指標變動緩慢，還夾帶公司裡其他所有事情造成的雜訊。

挑選與決策相符的離線指標。如果工作要聯絡前 5% 的使用者，就衡量前 5% 的精確率。AUC 會對每一個門檻取平均，包括你永遠不會用到的門檻。同一份指南的第 2 條說：先設計並實作指標，再決定 ML 系統要做什麼。

### 基準

指標的數值單獨存在時沒有意義。如果最好的替代方案只有 0.30，F1 0.56 就算好；如果一條規則能達到 0.60，那它就算差。每個模型都要跟三種基準比較：

- **簡單基準。** 永遠預測多數類別，或永遠預測訓練資料的平均值。我們在模型評估那一課用過這個檢查。
- **啟發式基準。** 一條來自領域知識的規則，或是一個在訓練資料上配適出來的單一特徵門檻。
- **現行系統。** 現在負責做這個決策的東西，即使那是一個拿著試算表的人。

提升量是模型分數減去最強基準的分數。在看結果之前就先訂好最低提升量，而且要大到足以支付多出來的這套系統。簡單基準通常很弱，啟發式基準才是難以打敗的那個。

### 資料與標籤的需求

訓練之前先回答這些問題：

- **標籤來源。** 哪一張表或哪一個事件定義了標籤？誰負責它？
- **標籤延遲。** 預測之後要多久才會拿到真實結果？詐欺的退單可能在付款後好幾週才出現。流失標籤要等到 30 天的時間範圍結束才會到。
- **標籤品質。** 誰來標註標籤？多常出錯？
- **預測當下是否可得。** 每個特徵在預測的那一刻都存在嗎？系統在結果發生之後才寫入的特徵，會把標籤洩漏進訓練裡。
- **每個類別的數量。** 有多少正例？只有兩百個正例的話，你就只能用簡單的模型。
- **時間切分。** 保留最近的一段時間作為測試。我們在時間序列那一課也是出於同樣的理由按時間切分資料。

### 延遲、吞吐量與成本預算

每一種服務設計都受三個數字限制：

- **延遲預算。** p99 延遲是 100 個請求中有 99 個不會超過的時間。付款檢查可能需要 50 ms 以內。每晚的報表可以花上好幾個小時。
- **尖峰吞吐量。** 系統規模要依最忙的那一分鐘來配置，而不是每日平均。尖峰 QPS 常常是平均值的好幾倍。
- **成本預算。** 用每天多少美元或每 1000 次預測多少美元來表示，這樣才能比較不同的設計。

Little 定律把前兩者連在一起：處理中的請求數等於吞吐量乘以延遲。每秒 400 個請求、每個 50 ms，任何時刻都有 20 個請求在處理中。

### 批次推論與線上推論

提供預測有兩種基本做法：

- **批次推論。** 一個排程工作替每個實體評分，把分數寫進資料表或鍵值儲存。應用程式在請求時讀取存好的分數。
- **線上推論。** 應用程式在請求時把特徵送到模型服務，等待分數回來。

| 特性 | 批次 | 線上 |
|---|---|---|
| 新鮮度 | 跟上一次執行一樣舊，再加上執行時間 | 使用請求當下的資料 |
| 請求延遲 | 一次鍵值讀取，幾 ms | 擷取特徵加上模型運算時間 |
| 成本驅動因素 | 實體數量乘以每天執行次數 | 依尖峰 QPS 配置的副本 |
| 新實體 | 下次執行前沒有分數 | 第一個請求就會被評分 |
| 故障時 | 舊分數仍可讀取 | 請求失敗或逾時 |

本課的工具會替這兩者估價。批次成本隨實體數量與每天執行次數成長。陳舊上限越短，執行次數就越多。線上成本隨尖峰流量成長，因為尖峰之間閒置的副本也要付錢。一個要跑一小時的批次工作，無論花多少錢都無法滿足低於一小時的陳舊上限。

混合式設計很常見：每晚的批次工作替已知使用者評分，線上路徑則替新使用者以及需要最新資料的請求評分。

### 部署模式

新模型分階段觸及使用者：

1. **影子（Shadow）。** 新模型收到一份即時流量的複本。系統記錄它的預測，但從不使用。你把延遲、錯誤率與預測分布拿來跟現行模型比較。
2. **金絲雀（Canary）。** 新模型對一小部分流量做出真正的決策，常見是 1% 到 5%。你分步擴大比例，一旦護欄被突破就回滾。
3. **A/B 測試。** 使用者被隨機分組，各自看到不同的模型。你用統計檢定衡量商業指標，而且需要足夠的流量與足夠的時間才看得出差異。

每個階段都需要能在幾分鐘內完成的回滾。讓舊版模型保持部署狀態，用設定來切換流量。LLM 服務那個階段會在[影子與金絲雀那一課](../../../17-infrastructure-and-production/20-shadow-canary-progressive/docs/en.md)和 [A/B 測試那一課](../../../17-infrastructure-and-production/21-ab-testing-llm-features/docs/en.md)中，針對語言模型講解同樣這三種模式。

### 回饋迴圈

當模型的決策改變了用來訓練下一版模型的資料，就存在回饋迴圈。Sculley 等人把直接與隱藏的回饋迴圈列為 ML 系統技術債的主要來源之一。三種常見情況：

- **介入會遮蔽標籤。** 流失模型寄出優惠，優惠留住了一些使用者。到了下個月，高風險使用者看起來很忠誠，重新訓練的模型就學到他們的特徵無法預測流失。
- **被封鎖的行動沒有結果。** 詐欺模型封鎖了一筆付款，所以那筆付款永遠不會有退單標籤。重新訓練的模型從被封鎖的那一區看到的詐欺範例會越來越少。
- **曝光限制了回饋。** 排序模型展示它排在最前面的商品，所以只有那些商品會累積點擊。

這些修正方法有一個共同的想法：保留一些沒有受到模型影響的資料。保留一個從不接受介入的小型隨機組。對一小部分流量給出隨機決策。在每個樣本旁記錄分數與決策，讓之後的訓練能分辨受影響的資料與乾淨的資料。

### 失效模式與安全預設

系統的每個部分遲早都會失效。在設計時就決定每種失效的預設行動，而不是等到事故發生時才決定：

| 失效 | 沒有計畫時的結果 | 安全預設 |
|---|---|---|
| 模型服務逾時 | 請求失敗 | 使用啟發式基準 |
| 每晚的批次工作失敗 | 分數遺失或變舊 | 在固定時間內提供最後一份正常的分數，之後改用規則 |
| 特徵缺失或超出範圍 | 模型替錯誤的輸入評分 | 使用文件記載的預設值並記錄這個事件 |
| 沒有歷史紀錄的新實體 | 沒有分數 | 使用規則或母體平均 |
| 分數分布突然移動 | 大規模的錯誤決策 | 暫停自動行動並通知人員 |

你在指標那一節建立的啟發式基準，同時也是大多數失效情況的預設值，所以要先把它做出來。

### 設計文件

設計文件在訓練開始之前，把上面的每一項決策記錄在同一個地方。本課的檢查器會替它的 JSON 版本評分。有六個項目會阻擋審查，因為每一項都會讓系統變得不安全或沒有用：

| 區段 | 它回答的問題 | 阻擋項 |
|---|---|---|
| 問題 | 預測什麼、哪個決策使用它、規則為什麼不夠用？ | 決策 |
| 指標 | 適用哪些離線、線上、商業與護欄指標？ | 商業指標 |
| 基準 | 適用哪些簡單、啟發式與現行系統基準？ | 啟發式或現行系統基準 |
| 資料 | 標籤從哪裡來、延遲多久、每個特徵在預測當下是否存在？ | 沒有洩漏 |
| 預算與服務 | 適用哪些延遲、尖峰 QPS、成本與陳舊上限？哪一種服務模式符合？ | 否 |
| 上線 | 適用哪些影子、金絲雀與 A/B 階段？要怎麼回滾？ | 影子或金絲雀，加上回滾 |
| 回饋迴圈 | 模型可能怎樣改變自己未來的資料？用什麼來保留乾淨的資料？ | 否 |
| 失效模式 | 每種失效的預設行動是什麼？ | 每種失效都有預設 |
| 監控 | 上線後要觀察什麼？ | 否 |

```figure
mlprod-serving-cost
```

## 動手實作

`code/main.py` 的程式碼只用標準函式庫。它包含三個工具：服務成本模型、基準比較器，以及設計文件檢查器。

### 步驟 1：描述工作負載與價格

工作負載存放流量數字與預算，成本模型存放價格。這些價格是為了練習而取的整數，不是廠商報價。

```python
@dataclass(frozen=True)
class Workload:
    name: str
    entities: int
    requests_per_day: int
    peak_qps: float
    max_staleness_hours: float
    latency_budget_ms: float


@dataclass(frozen=True)
class CostModel:
    batch_dollars_per_million: float = 0.40
    batch_job_hours: float = 1.0
    lookup_dollars_per_million: float = 0.25
    lookup_latency_ms: float = 4.0
    replica_dollars_per_hour: float = 0.50
    replica_qps: float = 200.0
    min_replicas: int = 2
    online_latency_ms: float = 35.0
```

### 步驟 2：替批次與線上服務估價

批次工作必須在陳舊上限內完成。兩次執行之間的間隔，等於上限減去工作時間。每次執行都會替每個實體評分，不管有沒有人要那個分數。

```python
def batch_plan(workload: Workload, costs: CostModel) -> ServingPlan:
    refresh_hours = workload.max_staleness_hours - costs.batch_job_hours
    if refresh_hours <= 0:
        return ServingPlan(
            "batch", False, math.inf, costs.lookup_latency_ms, math.inf, 0.0,
            "staleness limit is shorter than one batch job",
        )
    runs_per_day = 24.0 / refresh_hours
    predictions = workload.entities * runs_per_day
    dollars = (
        predictions / 1e6 * costs.batch_dollars_per_million
        + workload.requests_per_day / 1e6 * costs.lookup_dollars_per_million
    )
    ...
```

線上服務要付錢買足夠應付尖峰的副本，而且為了可用性，最少要有兩個：

```python
def online_plan(workload: Workload, costs: CostModel) -> ServingPlan:
    replicas = max(costs.min_replicas, math.ceil(workload.peak_qps / costs.replica_qps))
    dollars = replicas * costs.replica_dollars_per_hour * 24.0
    feasible = costs.online_latency_ms <= workload.latency_budget_ms
    ...
```

`choose_serving` 保留符合延遲與陳舊上限的方案，並回傳其中最便宜的那個。沒有任何方案符合時，它會回傳 `None`，這表示你得修改預算。

### 步驟 3：拿模型跟它的基準比較

比較器用同一個指標替模型與每個基準評分。它衡量的是相對於最強基準的提升量，而不是最弱的那個。

```python
def compare_to_baselines(
    y_true: list,
    model_pred: list,
    baselines: dict[str, list],
    metric,
    metric_name: str,
    higher_is_better: bool = True,
    min_lift: float = 0.02,
) -> BaselineReport:
    if not baselines:
        raise ValueError("a model needs at least one baseline")
    scores = {name: metric(y_true, pred) for name, pred in baselines.items()}
    pick = max if higher_is_better else min
    best_name = pick(scores, key=scores.get)
    model_score = metric(y_true, model_pred)
    lift = model_score - scores[best_name] if higher_is_better else scores[best_name] - model_score
    return BaselineReport(metric_name, {"model": model_score, **scores}, best_name, lift, min_lift)
```

啟發式基準是一條單一特徵規則。`fit_rule` 在訓練資料上把該特徵的每個值都試當門檻，留下 F1 最好的那個門檻。示範程式在合成的流失資料上訓練一個小型邏輯斯迴歸，並拿它跟三個基準比較。

### 步驟 4：替設計文件評分

每個檢查清單項目都有一個鍵、一個權重、一個阻擋旗標、一則訊息和一個檢查函式。阻擋項的權重是 2。

```python
CheckItem("decision", 2, True, "name the action that uses each prediction", lambda d: _text(d, "problem.decision")),
CheckItem("baselines", 2, True, "add a heuristic or current-system baseline", check_baselines),
CheckItem("no_leakage", 2, True, "confirm every feature exists at prediction time",
          lambda d: get_path(d, "data.features_available_at_prediction_time") is True),
CheckItem("serving_fit", 1, False, "pick a serving mode that meets the staleness, latency, and cost budgets",
          check_serving_fit),
```

`check_serving_fit` 重複使用成本模型。它從文件讀取工作負載的數字，並替所選的模式估價。當該模式不符合陳舊上限、延遲預算或每日成本預算時，這項檢查就不通過。一份寫著「batch」、陳舊上限卻只有三分鐘的文件，會在這項檢查失敗。成本模型裡沒有混合方案，所以寫著「hybrid」的文件在你完成練習 1 加上該方案之前，都會在這項檢查失敗。

`review_design_doc` 把通過項目的權重加總，再除以總權重。只有在分數達到 0.85 且沒有任何阻擋項失敗時，結論才會是「ready for review」。

### 步驟 5：執行

```bash
python3 code/main.py
npx tsx code/main.ts
```

```console
nightly churn scores
  ok batch        $0.91/day      4 ms  1.0 runs per day over 2,000,000 entities
  ok online      $24.00/day     35 ms  2 replicas sized for 40 peak QPS
  choose: batch

feed ranking, 2-hour freshness
  ok batch       $48.50/day      4 ms  24.0 runs per day over 5,000,000 entities
  ok online      $24.00/day     35 ms  2 replicas sized for 120 peak QPS
  choose: online

=== Model versus baselines (churn, metric F1) ===
  model                    0.564
  days_idle > 12.8688      0.500
  random at base rate      0.232
  majority class           0.000
  model beats the strongest baseline (days_idle > 12.8688) by +0.064
```

多數類別基準的 F1 是 0，因為它從不預測流失。配適出來的規則才是真正的對手。模型以 0.064 勝過它，所以模型值得保留。特徵比較弱時，規則可能會贏，那麼規則就是該部署的正確系統。

設計文件審查會印出那份有六個阻擋項的薄弱文件，以及分數 1.00 的完整文件。傳入一個路徑，就能審查你自己的文件：

```bash
python3 code/main.py my_design_doc.json
npx tsx code/main.ts my_design_doc.json
```

## 框架應用

工具中的每個部分，都對應到團隊在生產環境裡使用的工具。

**基準。** scikit-learn 以估計器的形式提供簡單基準，所以它們可以放進跟模型同一條管線裡：

```python
from sklearn.dummy import DummyClassifier, DummyRegressor
from sklearn.metrics import f1_score

majority = DummyClassifier(strategy="most_frequent").fit(X_train, y_train)
base_rate = DummyClassifier(strategy="stratified", random_state=0).fit(X_train, y_train)
mean_value = DummyRegressor(strategy="mean").fit(X_train, y_reg_train)

print(f1_score(y_test, majority.predict(X_test)))
```

`most_frequent` 對應 `majority_baseline`，`stratified` 對應 `base_rate_baseline`。scikit-learn 沒有啟發式基準，因為啟發式規則來自你的領域。

**批次服務。** 由 Apache Airflow 或 Dagster 這類工作流程排程器來執行評分工作。工作把分數寫進資料倉儲的資料表，或寫進 Redis、DynamoDB 這類鍵值儲存。

**線上服務。** KServe、BentoML、NVIDIA Triton 與 TorchServe 這類模型伺服器，把模型包在 HTTP 或 gRPC 端點後面。對小模型來說，一個載入模型的普通 Web 服務也行得通。

**上線。** Argo Rollouts 這類 Kubernetes 工具會為金絲雀發布切分流量。GrowthBook 與 Statsig 這類實驗平台會把使用者分配到 A/B 組並計算統計量。

**設計審查。** Breck 等人發表了 ML Test Score，這是一份針對生產環境 ML 系統的評分準則，涵蓋 28 項測試與監控需求。我們的檢查器比較小，它問的是在那些測試之前就該問的設計問題。

## 產出交付

本課產出 `outputs/skill-ml-design-review.md`。這個技能會逐區段審查一份 ML 設計文件，並先點出會阻擋審查的缺口。它也會用本課的批次與線上成本算式檢查服務模式的選擇。

## 練習

1. 在 `choose_serving` 中加入混合方案：已知使用者用批次評分，新使用者用線上評分。比較它每天的成本。
2. 修改流失資料，直到模型不再勝過規則。回報讓提升量消失的最小係數變動。
3. 在檢查清單中加入一個 `budgets.max_dollars_per_1k_predictions` 項目。寫一個在缺少它時會失敗的測試。
4. 替付款詐欺檢查寫一份 JSON 設計文件。執行檢查器，並修正每一個阻擋項。
5. 模擬流失的回饋迴圈。移除收到優惠的使用者的標籤，重新訓練，然後衡量 F1 的變化。

## 關鍵術語

| 術語 | 大家怎麼說 | 實際上是什麼 |
|------|----------------|----------------------|
| ML 任務 | 「做一個流失模型」 | 一個預測目標、一個實體、一個時間範圍，以及使用該預測的決策 |
| 離線指標 | 「模型分數」 | 上線前在保留的過往資料上計算的指標 |
| 線上指標 | 「即時數字」 | 模型運作時在真實流量上衡量的指標 |
| 商業指標 | 「目標」 | 決策必須改變的公司成果，透過實驗衡量 |
| 護欄指標 | 「不要造成傷害」 | 新模型上線時不能變差的指標 |
| 基準 | 「笨模型」 | 模型必須以設定的差距勝過的簡單、啟發式或現行系統預測器 |
| 批次推論 | 「預先算好的分數」 | 排程工作替每個實體評分，並把結果存起來供查詢 |
| 線上推論 | 「即時模型」 | 每個請求一到達，模型就替它評分 |
| 影子部署 | 「暗中上線」 | 新模型替即時流量評分，但沒有人使用它的輸出 |
| 金絲雀發布 | 「慢慢上線」 | 新模型替一小部分、逐漸增加的流量做決策，並備好回滾 |
| 回饋迴圈 | 「模型自己訓練自己」 | 模型的決策改變了用來訓練下一版模型的資料 |

## 延伸閱讀

- [Sculley et al., Hidden Technical Debt in Machine Learning Systems (NeurIPS 2015)](https://papers.nips.cc/paper/2015/hash/86df7dcfd896fcaf2674f757a2463eba-Abstract.html)：回饋迴圈、糾纏，以及模型周邊的系統成本
- [Google, Rules of Machine Learning](https://developers.google.com/machine-learning/guides/rules-of-ml)：關於第一個模型、指標，以及訓練與服務一致性的實用規則
- [Breck et al., The ML Test Score (IEEE Big Data 2017)](https://research.google/pubs/the-ml-test-score-a-rubric-for-ml-production-readiness-and-technical-debt-reduction/)：衡量上線準備度的 28 項測試
- [Kohavi, Tang, and Xu, Trustworthy Online Controlled Experiments (Cambridge University Press, 2020)](https://experimentguide.com/)：如何執行能給出正確答案的 A/B 測試
- [Sato, Wider, and Windheuser, Continuous Delivery for Machine Learning (2019)](https://martinfowler.com/articles/cd4ml.html)：資料、模型與部署管線的版本控管
- [Google Cloud, MLOps: Continuous delivery and automation pipelines in machine learning](https://cloud.google.com/architecture/mlops-continuous-delivery-and-automation-pipelines-in-machine-learning)：訓練與服務自動化的三個成熟度等級
