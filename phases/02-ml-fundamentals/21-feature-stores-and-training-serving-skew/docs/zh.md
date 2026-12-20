# 特徵儲存與訓練–服務偏差

> 一個特徵只有一份定義，卻有兩個讀取者。訓練讀取它在每個標籤時間點的歷史值，服務讀取它的最新值。當兩個讀取者的結果不一致，模型看到的就是它從沒訓練過的輸入。

**類型：** 實作
**程式語言：** Python, TypeScript
**先修單元：** 階段 2 · 08（特徵工程）、13（ML 管線）、15（時間序列）與 19（ML 系統設計）
**時間：** 約 100 分鐘

## 學習目標

- 描述離線儲存、線上儲存、實體、事件時間戳記與 TTL，以及它們各自的工作
- 實作時間點正確的聯結，並展示天真的聯結如何把未來的值複製進訓練資料
- 說出訓練–服務偏差的四個成因：兩條程式碼路徑、過時的特徵、不同的預設值，以及時間旅行
- 打造一個特徵註冊表，讓同一份定義同時供應訓練路徑與服務路徑
- 為新特徵回填過去日期的值，且不讀取每個日期之後的資料
- 比較記錄下來的服務特徵與訓練路徑在同一實體、同一時間的值，以偵測偏差

## 問題所在

一個團隊打造了一個流失模型。每個標籤表示某個使用者在標籤日之後的 30 天內是否沒有任何購買。團隊以 `user_id` 把標籤聯結到使用者特徵表，並在 `days_since_last_purchase` 上訓練一條規則。離線準確率是 0.948。

在即時流量上，這個模型的表現比一個更舊、更簡單的版本還差。特徵表存的是每個使用者的最新值，來自標籤日之後好幾週。一個最後一次購買在第 115 天的使用者，在第 175 天的快照中顯示閒置 60 天，所以特徵裡直接包含了答案。同時，另一個團隊在另一個服務裡把服務端的特徵重寫了一次。他們的 30 天視窗多含了一天，而且他們給新使用者的預設值是 -1，不是 365。

這兩個缺陷有同一個成因：訓練與服務用兩種不同的方式計算「同一個特徵」。本課從零打造特徵儲存的各個元件。你會寫出一個註冊表、一個回填、一個時間點聯結、一個帶 TTL 的線上儲存，以及一項偏差檢查。示範程式會用數字重現這兩個缺陷。

## 核心概念

### 同一個特徵的兩個讀取者

訓練與服務要求的特徵形狀不同：

| 特性 | 訓練（離線） | 服務（線上） |
|---|---|---|
| 問題 | 「1000 萬組（實體, 時間）配對各自的值是多少？」 | 「這一個實體現在的值是多少？」 |
| 時間 | 過去的許多時間點 | 現在 |
| 數量 | 每個工作數百萬列 | 每個請求一列 |
| 延遲 | 幾分鐘也沒問題 | 幾毫秒 |
| 儲存 | 離線儲存：帶時間戳記的完整歷史，存在欄式檔案或資料倉儲中 | 線上儲存：每個實體的最新值，存在鍵值資料庫中 |

特徵儲存從同一組特徵定義出發，讓兩個儲存都保持填滿。實體化是把最新值從離線儲存複製到線上儲存的工作。

```mermaid
flowchart LR
    R[Raw events] --> D[Feature definitions<br/>in the registry]
    D --> O[Offline store<br/>history with timestamps]
    O --> J[Point-in-time join<br/>with labels]
    J --> T[Training set]
    O --> M[Materialize]
    M --> N[Online store<br/>latest value per entity]
    N --> S[Serving request]
    S --> L[Logged features]
    L --> K[Skew check]
    J --> K
```

### 實體、時間戳記與 TTL

每一列特徵都可以用四個術語來描述：

- **實體（Entity）。** 特徵所描述的鍵，例如 `user_id` 或 `card_id`。
- **事件時間戳記。** 這個值成立的時間。「截至第 14 天」的購買次數，事件時間戳記就是第 14 天。
- **建立時間戳記。** 系統寫入這一列的時間。今天執行的回填所寫入的列，帶有舊的事件時間戳記與新的建立時間戳記。
- **TTL（存活時間）。** 一個值的最大年齡。比 TTL 還舊的值視為缺失，所以讀取者會使用預設值。

一組具有相同實體、來源與 TTL 的特徵，通常稱為特徵視圖（feature view）。

### 時間點正確的聯結

一列訓練資料會把一個標籤，跟標籤時間當下存在的特徵值配成一對。時間點聯結對每個標籤這樣做：

1. 找出同一個實體的特徵列。
2. 保留事件時間戳記在標籤時間戳記當下或之前的列。
3. 取其中最新的一列。
4. 如果標籤時間戳記減去它的事件時間戳記超過 TTL，就捨棄它。

以下是一個使用者、一個在第 16 天的標籤，以及每週一次的特徵列：

| 特徵列日期 | `purchases_30d` | 時間點聯結 | 以 `user_id` 做天真聯結 |
|---|---|---|---|
| 7 | 4 | | |
| 14 | 3 | 選中 | |
| 21 | 1 | 未來 | |
| 28 | 0 | 未來 | 選中 |

這個標籤問的是使用者在第 17 到 46 天之間有沒有買任何東西。第 28 天的那一列已經把標籤日之後的那段沉寂日子算進去了。它顯示 0 次購買，是因為使用者停止購買，而這正是標籤要衡量的事件。天真的聯結把答案複製進了輸入。

我們在時間序列那一課出於同樣的理由按時間切分資料。時間點聯結把這條規則套用到每一列，而不只是一個切分點。

### 訓練–服務偏差的成因

Google 的《Rules of Machine Learning》把訓練–服務偏差定義為訓練期間的表現與服務期間的表現之間的差異。它列出三個成因：兩條管線處理資料的方式不同、資料在訓練與服務之間發生變化，以及回饋迴圈。在特徵管線中，有四個具體的成因一再出現：

| 成因 | 發生了什麼 | 示範中的例子 |
|---|---|---|
| 兩條程式碼路徑 | 訓練與服務用不同的程式碼計算特徵 | 服務端的視窗包含第 `now - 30` 天，訓練端的視窗則不包含 |
| 過時的特徵 | 服務讀到的值與訓練使用的值年齡不同 | 訓練讀取每週快照，而一個新服務計算最新的值 |
| 不同的預設值 | 兩條路徑以不同方式填補缺失值 | 訓練對「還沒有購買」使用 365，服務使用 -1 |
| 時間旅行 | 訓練讀到標籤時間之後的值 | 天真的聯結對每個標籤都讀取最新的快照 |

同一份指南的第 32 條說：盡可能在訓練管線與服務管線之間重複使用程式碼。特徵儲存遵循這條規則，讓兩條路徑都呼叫同一份定義。

### 特徵註冊表

註冊表是特徵定義的目錄。每個項目都包含名稱、實體、來源、轉換、視窗、預設值、TTL、負責人、版本與說明。

有兩條規則能讓它保持安全：

- 兩條路徑都從註冊表讀取定義。沒有任何服務保留一份私有的轉換副本。
- 修改定義會建立新版本。舊版本保留下來，讓舊模型繼續使用它們訓練時用的特徵。

### 回填

新特徵沒有歷史，但訓練需要它在每一個舊標籤時間的值。回填會在每個過去的日期執行定義，並為每個實體與日期寫入一列。每次執行只讀取時間戳記在該日期當下或之前的事件。

回填消耗的運算量隨實體數乘以日期數成長。它還會帶來一種不易察覺的洩漏。今天執行的回填寫入的列帶有舊的事件時間戳記，但它可能讀到晚到或事後被修正的資料。嚴格的時間點聯結還會檢查建立時間戳記是否在標籤時間當下或之前。

### 偵測偏差

同一份指南的第 29 條說：在服務時記錄特徵，並把它們用在訓練中。即使只記錄一小部分樣本，也能讓你檢查一致性。把每個記錄下來的值，跟訓練路徑在同一實體、同一時間產生的值比較。針對每個特徵，回報不一致的比例與平均絕對差。

要找出成因，就比較三組配對：

1. 線上儲存讀取對上訓練聯結。這測試整個系統，偏差應該為零。
2. 即時計算對上訓練聯結。這把過時問題隔離出來。
3. 第二條程式碼路徑對上即時計算。這把程式碼差異（例如視窗與預設值）隔離出來。

```figure
mlprod-pit-join
```

## 動手實作

`code/main.py` 的程式碼只用標準函式庫。時間以整數天表示。一個每週執行的批次工作在第 7、14 天，依此類推直到第 175 天寫入特徵快照。

### 步驟 1：特徵定義與註冊表

`FeatureDefinition` 把轉換存成資料：一個彙總方式、一個視窗與一個預設值。它的 `compute` 方法從不讀取 `as_of` 之後的事件。

```python
@dataclass(frozen=True)
class FeatureDefinition:
    name: str
    entity: str
    aggregate: str
    window_days: int | None
    default: float
    version: int = 1
    owner: str = "growth-team"
    description: str = ""

    def compute(self, events: list[Event], as_of: int) -> float:
        visible = [e for e in events if e.day <= as_of]
        if self.window_days is not None:
            visible = [e for e in visible if e.day > as_of - self.window_days]
        if self.aggregate == "count":
            return float(len(visible))
        if self.aggregate == "sum":
            return round(sum(e.amount for e in visible), 2)
        if self.aggregate == "days_since_last":
            return float(as_of - max(e.day for e in visible)) if visible else self.default
        raise ValueError(f"unknown aggregate {self.aggregate!r}")
```

`FeatureRegistry.register` 接受同一份定義註冊兩次，但會拒絕名稱與版本相同、內容卻不同的定義。`fill_defaults` 讓兩條路徑對缺失值使用相同的預設值。

模型用 `spend_30d@1` 這樣的參照來固定一份定義。`compute` 與 `fill_defaults` 會解析這個參照，不含 `@` 的名稱則讀取最新版本。有 `@` 卻沒有版本號的參照會引發 `ValueError`，這樣打錯字時就不會在沒有任何警告的情況下讀到最新版本。這個參照也是每一筆儲存列中的鍵，所以回填、線上儲存與服務端讀取都使用被固定的那份定義。

### 步驟 2：回填離線儲存

```python
def backfill(registry: FeatureRegistry, names: list[str], events: list[Event], days: list[int]) -> list[FeatureRow]:
    rows = []
    for entity, entity_events in sorted(group_events(events).items()):
        for day in days:
            rows.append(FeatureRow(entity, day, registry.compute(names, entity_events, day)))
    return rows
```

示範程式為 299 個使用者在 25 個快照日回填三個特徵，總共 7475 列。

### 步驟 3：時間點聯結

把每個實體的列依日期排序一次。對每個標籤，`bisect_right` 找出在標籤日當下或之前的最後一列。TTL 檢查會捨棄太舊的列。

```python
def point_in_time_join(labels: list[LabelRow], rows: list[FeatureRow], ttl_days: int | None = None) -> list[JoinedRow]:
    by_entity: dict[str, list[FeatureRow]] = defaultdict(list)
    for row in rows:
        by_entity[row.entity].append(row)
    days_index = {}
    for entity, entity_rows in by_entity.items():
        entity_rows.sort(key=lambda r: r.day)
        days_index[entity] = [r.day for r in entity_rows]
    joined = []
    for label in labels:
        days = days_index.get(label.entity, [])
        pos = bisect.bisect_right(days, label.day) - 1
        match = by_entity[label.entity][pos] if pos >= 0 else None
        if match is not None and ttl_days is not None and label.day - match.day > ttl_days:
            match = None
        joined.append(JoinedRow(
            label.entity, label.day, label.label,
            match.day if match else None, match.values if match else None,
        ))
    return joined
```

### 步驟 4：衡量天真聯結造成的洩漏

`naive_latest_join` 只以實體做聯結，所以它對每個標籤都回傳最新的一列。示範程式在第 100、120 與 140 天建立標籤，並在每個訓練集上配適一條單一特徵規則。然後用第 145 天的標籤與時間點特徵測試這兩條規則：

```console
  naive join used a snapshot from after the label day for 100% of rows
  offline accuracy, naive join: 0.948 (rule: idle > 53 days)
  offline accuracy, PIT join:   0.893 (rule: idle > 19 days)
  accuracy on day 145, trained with naive join: 0.763
  accuracy on day 145, trained with PIT join:   0.876
```

天真聯結在離線時看起來比較好，0.948 對上 0.893。在新資料上它卻比較差，0.763 對上 0.876。洩漏的特徵把配適出來的門檻從閒置 19 天移到了 53 天。

### 步驟 5：線上儲存與實體化

線上儲存為每個實體保留一列，並拒絕比 TTL 還舊的列。`materialize` 只寫入日期在工作時間當下或之前的列。

```python
class OnlineStore:
    def __init__(self, ttl_days: int):
        self.ttl_days = ttl_days
        self._latest: dict[str, FeatureRow] = {}

    def write(self, row: FeatureRow) -> None:
        current = self._latest.get(row.entity)
        if current is None or row.day >= current.day:
            self._latest[row.entity] = row

    def read(self, entity: str, now: int) -> dict[str, float] | None:
        row = self._latest.get(entity)
        if row is None or row.day > now or now - row.day > self.ttl_days:
            return None
        return dict(row.values)
```

TTL 為 10 天時，在第 145 天讀取會回傳第 140 天的列。在第 160 天讀取、而中間沒有新的實體化時，會回傳預設值，因為那一列已經 20 天了。

### 步驟 6：偏差檢查

`detect_skew` 比較兩個以 `(entity, day)` 為鍵的視圖。它針對每個特徵回報不一致率與平均絕對差，並在超過 1% 的值不同時標記該特徵。當兩個視圖的鍵不同或沒有任何鍵時，它會引發 `ValueError`。缺少的請求可能把偏差藏起來，而沒有任何請求的檢查什麼也顯示不了。

```python
def detect_skew(
    training: dict[tuple[str, int], dict[str, float]],
    serving: dict[tuple[str, int], dict[str, float]],
    features: list[str],
    tolerance: float = 1e-6,
    max_mismatch_rate: float = 0.01,
) -> list[SkewReport]:
    if set(training) != set(serving):
        raise ValueError(f"{len(set(training) ^ set(serving))} keys are in only one view: log and compare the same requests")
    if not training:
        raise ValueError("no requests to compare")
    keys = sorted(training)
    reports = []
    for feature in features:
        diffs = [abs(training[k][feature] - serving[k][feature]) for k in keys]
        mismatches = sum(1 for d in diffs if d > tolerance)
        rate = mismatches / len(keys)
        mean_diff = sum(diffs) / len(keys)
        reports.append(SkewReport(feature, len(keys), rate, mean_diff, rate > max_mismatch_rate))
    return reports
```

示範程式記錄第 141 到 150 天的請求，並執行核心概念那一節的三組比較。請求池中包含 20 個沒有歷史紀錄的新使用者。

```bash
python3 code/main.py
npx tsx code/main.ts
```

```console
=== Skew checks on 383 logged requests, days 141 to 150 ===
  online store read  vs  training join (one definition, same snapshots)
    ok   days_since_last_purchase   mismatch   0.0%  mean |diff|    0.00
    ok   purchases_30d              mismatch   0.0%  mean |diff|    0.00
    ok   spend_30d                  mismatch   0.0%  mean |diff|    0.00
  fresh compute      vs  training join (staleness only)
    SKEW days_since_last_purchase   mismatch  83.0%  mean |diff|    2.77
    SKEW purchases_30d              mismatch  30.5%  mean |diff|    0.38
    SKEW spend_30d                  mismatch  37.1%  mean |diff|   16.77
  second code path   vs  fresh compute (code differences only)
    SKEW days_since_last_purchase   mismatch   5.5%  mean |diff|   20.07
    SKEW purchases_30d              mismatch  12.5%  mean |diff|    0.13
    SKEW spend_30d                  mismatch  12.5%  mean |diff|    5.09
```

依序解讀這三個區塊：

- **同一份定義，同樣的快照。** 線上儲存與訓練聯結讀取的是同樣的實體化列，所以偏差為零。
- **過時。** 在大多數請求上，最新的值都跟每週快照不同。這裡更新鮮的資料不會自動比較好，因為模型學習時用的值最多有六天之舊。
- **程式碼差異。** 第二條程式碼路徑在 12.5% 的視窗計數上不同，因為它的視窗多含了一天。它在 `days_since_last_purchase` 上只對新使用者不同，但差距很大：-1 對上 365。

## 框架應用

Feast 是一個開源的特徵儲存。從零寫的程式碼中的每個元件，在 Feast 中都有對應：

| 從零實作 | Feast |
|---|---|
| `FeatureDefinition`、`FeatureRegistry` | 特徵儲存庫中的 `Entity`、`FeatureView` 與 `Field`，用 `feast apply` 註冊 |
| `FeatureRow` 歷史 | 離線儲存，例如以 Parquet 檔案為來源的 `FileSource`，或資料倉儲的資料表 |
| 帶 TTL 的 `point_in_time_join` | `store.get_historical_features(entity_df=..., features=[...])` |
| `materialize` | `feast materialize-incremental <end time>` |
| `OnlineStore.read` | `store.get_online_features(features=[...], entity_rows=[...])` |
| 建立時間戳記檢查 | 來源上的 `created_timestamp_column` 與 `filter_by_created_timestamp=True` |

定義看起來像這樣。這段程式碼依照 Feast 的快速入門撰寫，執行本課並不需要它。

```python
from datetime import timedelta

from feast import Entity, FeatureView, Field, FileSource
from feast.types import Float32, Int64

user = Entity(name="user", join_keys=["user_id"])

user_activity_source = FileSource(
    name="user_activity_source",
    path="data/user_activity.parquet",
    timestamp_field="event_timestamp",
    created_timestamp_column="created",
)

user_activity = FeatureView(
    name="user_activity",
    entities=[user],
    ttl=timedelta(days=10),
    schema=[
        Field(name="purchases_30d", dtype=Int64),
        Field(name="spend_30d", dtype=Float32),
        Field(name="days_since_last_purchase", dtype=Int64),
    ],
    source=user_activity_source,
)
```

接著，訓練與服務讀取同一個特徵視圖：

```python
from feast import FeatureStore

store = FeatureStore(repo_path=".")

training_df = store.get_historical_features(
    entity_df=labels_df,
    features=["user_activity:purchases_30d", "user_activity:days_since_last_purchase"],
    filter_by_created_timestamp=True,
).to_df()

online = store.get_online_features(
    features=["user_activity:purchases_30d", "user_activity:days_since_last_purchase"],
    entity_rows=[{"user_id": 42}],
).to_dict()
```

`labels_df` 每個標籤一列，包含 `user_id`、`event_timestamp` 與標籤。Feast 的文件說明，TTL 是相對於實體 dataframe 中的每個時間戳記，而不是相對於查詢的時間。這與 `point_in_time_join` 中的 TTL 檢查一致。同一頁也說明了 `filter_by_created_timestamp=True`，它能防止回填的值洩漏進訓練資料。並不是每一種離線儲存都支援這個選項。不支援的儲存會引發錯誤，而不是默默忽略這個選項。

Tecton、Hopsworks 以及各大雲端 ML 平台中的特徵儲存，都採用同樣的離線／線上儲存分工。在偏差檢查方面，TensorFlow Data Validation 可以比較訓練資料與服務資料來偵測偏差。Breck 等人描述了 Google 端到端 ML 平台 TFX 中的資料驗證系統，其中也包括訓練–服務偏差。

## 產出交付

本課產出 `outputs/skill-feature-skew-audit.md`。這個技能會稽核一條特徵管線是否有時間旅行與訓練–服務偏差。它會逐一檢視聯結、定義、預設值、每條路徑的新鮮度，以及偏差檢查所需的紀錄。

## 練習

1. 把快照間隔從 7 天改成 1 天。重新執行過時比較，並解釋結果。
2. 把 TTL 設成 3 天。計算有多少訓練列失去特徵而改用預設值。
3. 在 `FeatureRow` 中加入建立日期。讓聯結忽略在標籤日之後寫入的列。
4. 把 `spend_7d` 註冊為 `spend_30d` 的第 2 版。回填它，並從註冊表印出兩個版本。
5. 修正 `legacy_serving_features`，直到第三項偏差檢查通過。列出每一項修改。

## 關鍵術語

| 術語 | 大家怎麼說 | 實際上是什麼 |
|------|----------------|----------------------|
| 特徵儲存 | 「特徵的資料庫」 | 從同一組定義計算特徵，並同時提供給訓練與服務的系統 |
| 離線儲存 | 「訓練資料」 | 帶事件時間戳記的完整特徵歷史，供訓練工作與回填讀取 |
| 線上儲存 | 「特徵快取」 | 每個實體的最新值，由服務路徑以毫秒級讀取 |
| 實體 | 「ID」 | 特徵所描述的鍵，例如一個使用者或一張卡片 |
| 事件時間戳記 | 「發生的時間」 | 特徵值成立的時間 |
| 時間點聯結 | 「as-of 聯結」 | 把每個標籤與標籤時間當下或之前最新的特徵列配對的聯結 |
| TTL | 「過期時間」 | 特徵值被讀取者視為缺失之前的最大年齡 |
| 實體化 | 「同步到線上」 | 把最新的特徵值從離線儲存複製到線上儲存的工作 |
| 回填 | 「計算歷史」 | 在過去的日期執行特徵定義，以建立它的歷史 |
| 訓練–服務偏差 | 「離線明明好好的」 | 訓練與服務之間在特徵或行為上的差異 |

## 延伸閱讀

- [Feast, Point-in-time joins](https://docs.feast.dev/getting-started/concepts/point-in-time-joins)：TTL 的語意與建立時間戳記篩選
- [Feast documentation](https://docs.feast.dev/)：特徵視圖、離線儲存、線上儲存與實體化
- [Google, Rules of Machine Learning](https://developers.google.com/machine-learning/guides/rules-of-ml)：從第 29 條到第 37 條的訓練–服務偏差規則
- [Breck et al., Data Validation for Machine Learning (SysML 2019)](https://research.google/pubs/data-validation-for-machine-learning/)：Google 的資料驗證，包括訓練–服務偏差
- [TensorFlow Data Validation guide](https://www.tensorflow.org/tfx/guide/tfdv)：結構描述檢查、偏差偵測與漂移偵測
- [Sculley et al., Hidden Technical Debt in Machine Learning Systems (NeurIPS 2015)](https://papers.nips.cc/paper/2015/hash/86df7dcfd896fcaf2674f757a2463eba-Abstract.html)：模型周邊的資料相依性與管線技術債
