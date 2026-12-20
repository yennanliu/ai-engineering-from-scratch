# AI 工程用的 Python

> 這門課大部分的程式碼，都用同一小組 Python 慣用寫法。在數學課和模型課開始依賴它們之前，先在這裡把它們學起來。

**類型：** 實作
**程式語言：** Python, TypeScript
**先修單元：** 開發環境、Python 環境
**時間：** 約 120 分鐘

## 學習目標

- 讀懂並寫出課程程式碼最常用的慣用寫法，從解包、f-string 到 dataclass 與推導式。
- 找出三種不報錯卻給出錯誤結果的 Python 陷阱：共用的串列、可變的預設引數，以及已經用完的產生器。
- 只用標準函式庫，寫出 CSV 與 JSON 載入器、固定種子的資料切分，以及小批次產生器。
- 用純 Python 寫出內積、平均值與標準差，並量測它們的速度與記憶體用量。
- 說明為什麼對數字跑純 Python 迴圈很慢，以及 NumPy 的廣播如何把迴圈搬進編譯過的程式碼。

## 問題所在

這個階段之後的課程，用的是純 Python 來寫數學和模型。課程裡的 541 個 Python 檔案中，有 276 個 import 了 `dataclasses`。另外有 187 個檔案呼叫 `random.seed`，或建立一個 `random.Random` 產生器。如果你對這些慣用寫法還不熟，想讀數學的時候，你會卡在讀語法。

Python 還有一些行為會給出錯誤結果，卻沒有任何錯誤訊息。兩個名稱可以指向同一個串列，所以透過其中一個名稱做的修改，另一個名稱也看得到。預設引數會把它的值從這次呼叫保留到下次呼叫。產生器跑過一輪就空了，所以第二個訓練 epoch 拿不到任何資料，損失也就不會變。

最後一個問題是速度。在我們的測試筆電上，用純 Python 迴圈處理一百萬個浮點數大約花了 30 毫秒。NumPy 算同樣的內積不到 1 毫秒。你需要知道背後的原因，才能在清楚易讀的迴圈和陣列運算之間做選擇。

## 核心概念

### 課程程式碼用了什麼

我們用 `ast` 模組解析了 `phases/*/*/code/` 底下全部 541 個 Python 檔案。下表統計每種語法結構至少出現一次的檔案數。這些數字是我們寫這一課那天的結果，會隨著新增課程而改變。

| 語法結構 | 檔案數 | 比例 |
|-----------|-------|-------|
| 函式定義 | 541 | 100% |
| `if __name__ == "__main__":` | 529 | 98% |
| f-string | 517 | 96% |
| 元組解包 | 448 | 83% |
| 類別 | 379 | 70% |
| 串列推導式 | 375 | 69% |
| 函式的型別提示 | 342 | 63% |
| 產生器運算式 | 326 | 60% |
| 切片 | 314 | 58% |
| `lambda` | 175 | 32% |
| `try` 與 `except` | 120 | 22% |
| `with` 陳述式 | 96 | 18% |
| 字典推導式 | 93 | 17% |
| 使用 `yield` 的產生器函式 | 14 | 3% |

從 import 可以看出哪些標準模組比較重要。541 個檔案中，有 340 個開頭是 `from __future__ import annotations`，276 個 import 了 `dataclasses`。`math`、`random` 和 `json` 模組分別出現在 187、175 和 126 個檔案中。`collections` 模組出現在 70 個檔案中，`itertools` 則只有 4 個。

沒有任何一課呼叫 `map()` 或 `filter()`，這些工作都由推導式來做。帶 `key=` 函式呼叫 `sorted`、`min`、`max` 或 `.sort` 的檔案超過 140 個。這一課會把最多時間花在這些清單前段的慣用寫法上。

### 名稱指向物件

在 Python 裡，變數是一個指向物件的名稱。賦值是把名稱綁定到物件上，不會複製物件。當兩個名稱指向同一個串列時，透過任一個名稱做的修改，兩個名稱都看得到。數字、字串和元組無法改變，所以這條規則對它們不會造成問題。串列、字典和集合可以改變，所以當你需要一份獨立的版本時，要先複製。

### 串列存的是指標，陣列存的是數字

Python 串列並不直接存數字。它存的是指標，每個指標指向一個完整的 Python 物件。在 64 位元的 CPython 上，每個指標佔 8 位元組，每個 `float` 物件佔 24 位元組。NumPy 的 `float64` 陣列則把原始的 8 位元組數值，一個挨著一個存放在同一塊記憶體裡。

```mermaid
graph LR
    subgraph PY["Python list of 3 floats"]
        L["list object<br/>3 pointers, 8 bytes each"] --> F1["float object<br/>24 bytes"]
        L --> F2["float object<br/>24 bytes"]
        L --> F3["float object<br/>24 bytes"]
    end
    subgraph NP["NumPy float64 array of 3 values"]
        A["one data block<br/>3 values, 8 bytes each"]
    end
```

對串列跑迴圈時，每個元素都要做很多工作。直譯器一次執行一條位元組碼指令。對每個元素，它要跟著指標找到物件，並檢查每個運算元的型別。然後它呼叫浮點數乘法的程式碼，再建立一個 Python 浮點數物件來裝結果。

NumPy 做的是同樣的算術，但它是在編譯過的程式碼裡，對原始數值跑迴圈。它對整個陣列只檢查一次資料型別，也不會替每個元素建立 Python 物件。向量化程式碼描述的是對整個陣列做的單一運算，例如 `(x - mean) / std`，由函式庫來跑迴圈。這一課的向量函式都遵守這個規則：每個函式只做一個陣列運算，所以你之後可以把它換成一個 NumPy 呼叫。

### 串列存著每一個項目，產生器只存一個

串列推導式會在下一行執行之前，把每個項目都建好。產生器則是每當呼叫端要下一個項目時，才建出一個。串列的記憶體會隨項目數量增加；產生器的記憶體不論項目多少，都大致不變。

產生器只能跑一次。最後一個項目之後，每次再要下一個都會引發 `StopIteration`，所以第二個 `for` 迴圈從它那裡拿不到任何項目。訓練程式碼每個 epoch 讀一次資料集，所以每個 epoch 都必須建立一個新的產生器。

產生器函式在課程程式碼裡很少見。不過深度學習課程用的資料載入器，都是由批次組成的可迭代物件，所以這個概念出現在每一個訓練迴圈裡。下圖用同樣的八列資料展示這兩種做法。

```figure
s0-list-vs-generator
```

## 你需要的慣用寫法

本節每個程式區塊都能單獨執行。把它存成檔案，用 `python3` 執行即可。這些區塊需要 Python 3.11 或更新版本，也就是我們在開發環境那一課安裝的版本。

### 1. 值、容器與解包

Python 有四種內建容器。要學會什麼時候用哪一種。

| 型別 | 範例 | 有序 | 可改變 | 在課程中的典型用途 |
|------|---------|---------|------------|---------------------------|
| `list` | `[0.5, 1.2]` | 是 | 是 | 樣本、損失、權重 |
| `tuple` | `(32, 784)` | 是 | 否 | 形狀、固定的紀錄、字典的鍵 |
| `dict` | `{"lr": 0.01}` | 依插入順序 | 是 | 設定、詞彙表、JSON 列 |
| `set` | `{"cat", "dog"}` | 否 | 是 | 不重複的詞元、檢查重疊 |

下面這個區塊示範賦值不會複製串列。

```python
weights = [0.5, -1.2, 3.0]
alias = weights
alias[0] = 99.0
print(weights)

independent = list(weights)
independent[1] = 0.0
print(weights, independent)

grid = [[0] * 3] * 2
grid[0][0] = 1
print(grid)

grid = [[0] * 3 for _ in range(2)]
grid[0][0] = 1
print(grid)
```

```text
[99.0, -1.2, 3.0]
[99.0, -1.2, 3.0] [99.0, 0.0, 3.0]
[[1, 0, 0], [1, 0, 0]]
[[1, 0, 0], [0, 0, 0]]
```

運算式 `[[0] * 3] * 2` 會產生一個外層串列，裡面有兩個參照指向同一個內層串列。推導式則替每一列建立新的內層串列。數學階段會用串列來建構矩陣，所以請用推導式的寫法。

解包會在一行內把序列的各個項目指派給多個名稱。加了星號的名稱會收集剩下的項目。f-string 會把運算式的值放進字串裡，冒號後面可以選擇性地加上格式。

```python
shape = (32, 784)
batch_size, n_features = shape
first, *middle, last = [1, 2, 3, 4, 5]
x, y = 1.0, 3.0
x, y = y, x

config = {"lr": 0.01, "epochs": 5}
config["seed"] = 7
tokens = ["the", "cat", "sat", "on", "the", "mat"]
vocab = set(tokens)

print(batch_size, n_features, first, middle, last, x, y)
print(config.get("momentum", 0.9), "cat" in vocab, len(vocab))
print(f"lr={config['lr']:.0e} loss={0.123456:.3f} n={60_000:,} {batch_size=}")
```

```text
32 784 1 [2, 3, 4] 5 3.0 1.0
0.9 True 5
lr=1e-02 loss=0.123 n=60,000 batch_size=32
```

`dict.get` 在鍵不存在時回傳預設值。對集合做 `in` 測試，不論集合多大，花的時間都差不多。`{batch_size=}` 這種寫法會同時印出名稱與值，除錯時很方便。

切片 `a[start:stop:step]` 包含 `start`、不包含 `stop`。負的索引從尾端往回數。串列的切片是一個新的串列，所以對大型串列取切片，會複製它所有的指標。

```python
tokens = ["<s>", "the", "cat", "sat", "on", "the", "mat", "</s>"]
print(tokens[1:-1])
print(tokens[:3], tokens[-3:])
print(tokens[::2])
print(tokens[::-1][:2])
windows = [tokens[i:i + 3] for i in range(len(tokens) - 2)]
print(len(windows), windows[0])
```

```text
['the', 'cat', 'sat', 'on', 'the', 'mat']
['<s>', 'the', 'cat'] ['the', 'mat', '</s>']
['<s>', 'cat', 'on', 'mat']
['</s>', 'mat']
6 ['<s>', 'the', 'cat']
```

### 2. 推導式

推導式用一個運算式，從可迭代物件建出串列、字典或集合。讀起來就像它所描述的數學。

```python
scores = [0.91, 0.42, 0.77, 0.15, 0.66]
labels = [1 if s >= 0.5 else 0 for s in scores]
high = [s for s in scores if s > 0.6]
squares = {i: i * i for i in range(4)}
lengths = {len(word) for word in ["a", "bb", "cc", "ddd"]}
sum_sq = sum(s * s for s in scores)

matrix = [[1, 2, 3], [4, 5, 6]]
transposed = [list(column) for column in zip(*matrix)]
flat = [v for row in matrix for v in row]

print(labels, high, squares, lengths, round(sum_sq, 4))
print(transposed, flat)
```

```text
[1, 0, 1, 0, 1] [0.91, 0.77, 0.66] {0: 0, 1: 1, 2: 4, 3: 9} {1, 2, 3} 2.0555
[[1, 4], [2, 5], [3, 6]] [1, 2, 3, 4, 5, 6]
```

結尾的 `if` 只保留部分項目。`for` 前面的運算式可以是條件運算式 `a if condition else b`。兩個 `for` 子句的執行順序，和兩層巢狀迴圈相同。

圓括號會產生產生器運算式。在 `sum(s * s for s in scores)` 裡，`sum` 一次讀一個平方值，Python 不會建立任何串列。在 `zip(*matrix)` 裡，星號把每一列當成獨立的引數傳進去，`zip` 再把每個位置上的項目配成一組。

### 3. 函式、引數與閉包

預設值讓引數變成可選的。關鍵字引數在呼叫時寫出參數名稱。參數列表中單獨一個 `*`，會讓它後面的參數變成只能用關鍵字傳入（keyword-only）。

```python
def clip(value, low=0.0, high=1.0):
    return max(low, min(high, value))


def train(data, *, lr=0.01, epochs=3):
    return f"{len(data)} samples, lr={lr}, epochs={epochs}"


def make_scaler(factor):
    def scale(values):
        return [v * factor for v in values]
    return scale


print(clip(1.7), clip(-3.0, low=-1.0), clip(0.4, high=0.3))
print(train([1, 2, 3], lr=0.1))
to_percent = make_scaler(100)
print(to_percent([0.25, 0.5]))
```

```text
1.0 -1.0 0.3
3 samples, lr=0.1, epochs=3
[25.0, 50.0]
```

有了只能用關鍵字傳入的引數，像 `train(data, 0.1, 3)` 這樣的呼叫會引發 `TypeError`。呼叫端必須寫出 `lr=0.1`，兩個數字就不會意外對調位置。

內層函式 `scale` 用到了建立它的那個函式裡的 `factor`。只要 `scale` 還存在，Python 就會保留 `factor`。會保留建立者變數的函式，就是閉包。「動手實作」裡的標準化器就用閉包來保存訓練資料的統計量。

`lambda` 是只有一個運算式、沒有名稱的函式。課程程式碼大多把它當成 `key=` 函式使用，第 8 部分會示範。

Python 只在執行 `def` 陳述式時計算一次預設值。每一次使用預設值的呼叫，拿到的都是同一個物件。

```python
def add_bad(item, bucket=[]):
    bucket.append(item)
    return bucket


def add_good(item, bucket=None):
    if bucket is None:
        bucket = []
    bucket.append(item)
    return bucket


add_bad("a")
print(add_bad("b"))
add_good("a")
print(add_good("b"))
```

```text
['a', 'b']
['b']
```

串列、字典或集合的預設值請用 `None`，再在函式內建立新的物件。

### 4. 類別與 dataclass

`@dataclass` 裝飾器會根據有型別註記的欄位，替你寫好 `__init__`、`__repr__` 和 `__eq__`。加上 `frozen=True` 後，物件建立後就無法改變，可以拿來當字典的鍵，或放進集合裡。

```python
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Example:
    features: tuple[float, ...]
    label: int


@dataclass
class TrainConfig:
    lr: float = 0.01
    epochs: int = 5
    hidden: list[int] = field(default_factory=lambda: [64, 32])

    def describe(self):
        return f"lr={self.lr} epochs={self.epochs} hidden={self.hidden}"


ex = Example((1.5, 2.0), 1)
print(ex)
print(ex == Example((1.5, 2.0), 1), len({ex, Example((1.5, 2.0), 1)}))
print(TrainConfig(epochs=10).describe())
try:
    ex.label = 0
except AttributeError as err:
    print(type(err).__name__)
```

```text
Example(features=(1.5, 2.0), label=1)
True 1
lr=0.01 epochs=10 hidden=[64, 32]
FrozenInstanceError
```

`field(default_factory=...)` 讓每個實例拿到一個新的串列。它在 dataclass 裡解決了第 3 部分提到的共用預設值問題。

特殊方法把類別接上 Python 的語法。`len(ds)` 會呼叫 `__len__`，`ds[2]` 會呼叫 `__getitem__`。

```python
class SquaresDataset:
    def __init__(self, n):
        self.n = n

    def __len__(self):
        return self.n

    def __getitem__(self, index):
        if not 0 <= index < self.n:
            raise IndexError(index)
        return index, index * index


ds = SquaresDataset(4)
print(len(ds), ds[2])
print(list(ds))
```

```text
4 (2, 4)
[(0, 0), (1, 1), (2, 4), (3, 9)]
```

`list(ds)` 裡面的 `for` 迴圈，即使沒有 `__iter__` 方法也能運作。Python 會依序用 0、1、2……呼叫 `__getitem__`，直到拿到 `IndexError` 為止。PyTorch 的 map-style 資料集用的也是同樣這兩個方法：`__len__` 與 `__getitem__`。

### 5. 迭代器與產生器

可迭代物件（iterable）是任何 `for` 迴圈能接受的物件。`iter()` 從它取得一個迭代器，`next()` 向迭代器要一個項目。當迭代器沒有項目了，就會引發 `StopIteration`。`for` 迴圈會替你呼叫 `next()`，並在遇到 `StopIteration` 時停下。

```python
numbers = [10, 20, 30]
it = iter(numbers)
print(next(it), next(it), next(it))
try:
    next(it)
except StopIteration:
    print("no more items")


def countdown(n):
    while n > 0:
        yield n
        n -= 1


gen = countdown(3)
print(type(gen).__name__)
print(list(gen))
print(list(gen))
```

```text
10 20 30
no more items
generator
[3, 2, 1]
[]
```

函式主體中有 `yield` 的函式就是產生器函式。呼叫它不會執行任何程式碼，而是回傳一個產生器物件。每次 `next()` 會把主體執行到下一個 `yield`，然後在那裡暫停。第二次 `list(gen)` 是空的，因為第一次已經把產生器用完了。

產生器可以一次讀檔案的一行。

```python
import os
import tempfile


def read_rows(path):
    with open(path, encoding="utf-8") as fh:
        header = fh.readline().rstrip("\n").split(",")
        for line in fh:
            yield dict(zip(header, line.rstrip("\n").split(",")))


with tempfile.TemporaryDirectory() as tmp:
    path = os.path.join(tmp, "rows.csv")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("x,label\n")
        fh.writelines(f"{i * 0.5},{i % 2}\n" for i in range(5))
    rows = read_rows(path)
    print(next(rows))
    print(sum(1 for _ in rows))
```

```text
{'x': '0.0', 'label': '0'}
4
```

`read_rows` 一次只在記憶體裡保留檔案的一行。它就是圖中的那個 `read_rows`。為了讓範例簡短，它直接用逗號切分。真實的 CSV 檔案可能在加引號的欄位裡含有逗號，所以「動手實作」會用 `csv` 模組。

```python
import sys

as_list = [i * i for i in range(1_000_000)]
as_generator = (i * i for i in range(1_000_000))
print(sys.getsizeof(as_list), sys.getsizeof(as_generator))
print(sum(as_list) == sum(as_generator))
```

在 64 位元的 CPython 上，串列回報約 8 MB，產生器約 200 位元組。`sys.getsizeof` 只計算串列裡的指標，整數物件本身用掉的記憶體更多。「動手實作」會用 `tracemalloc` 量測真正的峰值，這是我們在除錯與效能分析那一課用過的工具。

### 6. 情境管理器與例外

`with` 陳述式會先執行設定程式碼，接著執行主體，最後執行清理程式碼。即使主體引發例外，清理程式碼還是會執行。`open()` 回傳的檔案物件就是一個情境管理器，它會負責關閉檔案。

在除錯與效能分析那一課，我們寫了一個有 `__enter__` 與 `__exit__` 的 `Timer` 類別。`contextlib.contextmanager` 裝飾器可以從一個產生器做出同類的物件。`yield` 之前的程式碼是設定，`finally` 區塊是清理。

```python
import time
from contextlib import contextmanager


@contextmanager
def timer(label):
    start = time.perf_counter()
    try:
        yield
    finally:
        print(f"{label}: {(time.perf_counter() - start) * 1000:.1f} ms")


def parse_label(text):
    try:
        return int(text)
    except ValueError:
        raise ValueError(f"label must be an integer, got {text!r}") from None


with timer("sum of squares"):
    total = sum(i * i for i in range(200_000))

print(parse_label("3"))
try:
    parse_label("cat")
except ValueError as err:
    print("rejected:", err)
```

```text
sum of squares: 9.4 ms
3
rejected: label must be an integer, got 'cat'
```

你機器上的時間會不一樣。在 `except` 子句裡寫出你預期的確切例外，例如 `ValueError` 或 `KeyError`。沒有指定例外型別的 `except:` 子句也會攔下 `KeyboardInterrupt`，所以包含它的迴圈可能按 Ctrl+C 也停不下來。輸入有誤時，引發一個附帶清楚訊息的例外。當你的訊息要取代原本的 traceback 時，加上 `from None`。

### 7. 型別提示、模組與 main 守衛

型別提示告訴讀者一個函式接受什麼、回傳什麼。Python 在執行程式碼時不會檢查它們。型別檢查器（例如 mypy）會在程式碼執行之前讀取它們。

```python
from __future__ import annotations

from collections.abc import Iterable, Sequence


def mean(values: Sequence[float]) -> float:
    if not values:
        raise ValueError("mean() needs at least one value")
    return sum(values) / len(values)


def count_tokens(docs: Iterable[str]) -> int:
    return sum(len(doc.split()) for doc in docs)


def main() -> None:
    print(mean([1.0, 2.0, 4.0]))
    print(count_tokens(["the cat sat", "on the mat"]))
    print(mean.__annotations__)


if __name__ == "__main__":
    main()
```

```text
2.3333333333333335
6
{'values': 'Sequence[float]', 'return': 'float'}
```

加上 `from __future__ import annotations` 後，Python 會把每個提示存成字串，就像最後一行顯示的那樣。`Sequence` 指任何支援 `len()` 和索引的物件，例如串列或元組。`Iterable` 指任何 `for` 迴圈能接受的物件。許多課程檔案改從 `typing` import 同樣的名稱，那樣也可以。

每個 `.py` 檔案都是一個模組。用 `python3 file.py` 執行檔案時，Python 會把它的 `__name__` 設成 `"__main__"`。當另一個檔案 import 它時，`__name__` 是模組名稱。守衛只在第一種情況下呼叫 `main()`。有了這個守衛，`code/tests/` 裡的測試才能 import `main.py`，而不會啟動示範程式。

### 8. 檔案、JSON、CSV 與排序

`pathlib.Path` 用 `/` 串接路徑，一次呼叫就能讀寫整個檔案。一定要指定 `encoding="utf-8"`，因為預設編碼取決於作業系統。

```python
import csv
import json
import tempfile
from pathlib import Path

rows = [
    {"text": "great movie", "label": 1, "score": 0.93},
    {"text": "boring plot", "label": 0, "score": 0.12},
    {"text": "fine acting", "label": 1, "score": 0.58},
]

with tempfile.TemporaryDirectory() as tmp:
    json_path = Path(tmp) / "reviews.json"
    json_path.write_text(json.dumps(rows, indent=2), encoding="utf-8")
    from_json = json.loads(json_path.read_text(encoding="utf-8"))

    csv_path = Path(tmp) / "reviews.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=["text", "label", "score"])
        writer.writeheader()
        writer.writerows(rows)
    with csv_path.open(newline="", encoding="utf-8") as fh:
        from_csv = list(csv.DictReader(fh))

print(from_json == rows)
print(from_csv[0])

by_score = sorted(rows, key=lambda r: r["score"], reverse=True)
print([r["text"] for r in by_score])
print(max(rows, key=lambda r: r["score"])["text"])
print([r["text"] for r in sorted(rows, key=lambda r: (-r["label"], r["text"]))])
```

```text
True
{'text': 'great movie', 'label': '1', 'score': '0.93'}
['great movie', 'fine acting', 'boring plot']
great movie
['fine acting', 'great movie', 'boring plot']
```

JSON 會把數字保留為數字。CSV 則把每個欄位都以字串傳回，所以你必須逐一轉換欄位。開啟 CSV 檔案時要加上 `newline=""`，這是 `csv` 文件要求的做法。

`key=` 函式回傳 Python 拿來比較每個項目的值。`sorted`、`min` 和 `max` 都接受它。元組形式的鍵會先依第一個值排序，只有遇到平手時才用第二個值。負號讓較大的標籤排在前面。Python 的排序是穩定的，所以鍵相等的項目會保持原本的順序。

### 9. 計數、分組與迭代器工具

這兩個模組提供了一般串列和字典沒有的資料結構與迭代器工具。

```python
from collections import Counter, defaultdict, deque
from itertools import chain, islice, product

labels = ["cat", "dog", "cat", "bird", "cat", "dog"]
counts = Counter(labels)
print(counts.most_common(2))

positions = defaultdict(list)
for i, label in enumerate(labels):
    positions[label].append(i)
print(dict(positions))

recent = deque(maxlen=3)
for loss in [2.0, 1.5, 1.2, 1.1, 0.9]:
    recent.append(loss)
print(list(recent), round(sum(recent) / len(recent), 3))

print(list(product([0.1, 0.01], [16, 32])))
print(list(chain([1, 2], [3], [4, 5])))
print(list(islice(range(100), 5, 10)))
```

```text
[('cat', 3), ('dog', 2)]
{'cat': [0, 2, 4], 'dog': [1, 5], 'bird': [3]}
[1.2, 1.1, 0.9] 1.067
[(0.1, 16), (0.1, 32), (0.01, 16), (0.01, 32)]
[1, 2, 3, 4, 5]
[5, 6, 7, 8, 9]
```

`Counter` 計算可雜湊項目的數量，例如標籤或詞元。`defaultdict(list)` 在你第一次用到新鍵時建立一個空串列，所以分組迴圈不需要檢查鍵是否存在。`deque(maxlen=3)` 在你加入第四個項目時移除最舊的一個，形成一個涵蓋最近幾次損失的移動視窗。`enumerate` 會連同索引一起給出每個項目。

`product` 給出輸入的所有組合，也就是一個超參數網格。`chain` 把多個可迭代物件頭尾相接。`islice` 可以從任何迭代器（包括產生器）取出一段切片。「動手實作」裡的小批次產生器就用了 `islice`。

### 10. 為什麼對數字跑迴圈很慢

`dis` 模組會印出直譯器替一個函式執行的位元組碼指令。

```python
import dis


def dot(a, b):
    total = 0.0
    for x, y in zip(a, b):
        total += x * y
    return total


dis.dis(dot)
```

從 `FOR_ITER` 到跳回它的那段指令，每個元素都會執行一次。也就是每做一次乘法和加法，大約要跑十條指令。確切的指令名稱在不同 Python 版本之間會有差異。

迴圈裡以位元組碼執行的步驟越少，迴圈就越快。像 `sum`、`map` 和 `zip` 這些內建函式都是用 C 寫的。「動手實作」會在純 Python 中量測這個效果，「框架應用」則把整個迴圈搬進 NumPy。

## 動手實作

現在來建出後面課程需要的元件。完整版本是 `code/main.py`，由 `code/tests/test_main.py` 測試。下面每個區塊都能單獨執行。

### 步驟 1：紀錄型別與資料集載入器

載入器把 CSV 檔案或 JSON 檔案讀成同一種形式：一個浮點數特徵的元組，加上一個整數標籤。

```python
import csv
import json
import tempfile
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Record:
    features: tuple[float, ...]
    label: int


def row_to_record(row, names, label_field="label"):
    if label_field not in row:
        raise ValueError(f"row has no {label_field!r} field: {row}")
    if set(row) != {*names, label_field}:
        raise ValueError(f"row fields {list(row)} do not match {[*names, label_field]}")
    return Record(tuple(float(row[name]) for name in names), int(row[label_field]))


def load_records(path, label_field="label"):
    path = Path(path)
    if path.suffix == ".json":
        rows = json.loads(path.read_text(encoding="utf-8"))
    elif path.suffix == ".csv":
        with path.open(newline="", encoding="utf-8") as fh:
            rows = list(csv.DictReader(fh))
    else:
        raise ValueError(f"unsupported file type: {path.suffix!r}")
    if not rows:
        return []
    names = [key for key in rows[0] if key != label_field]
    return [row_to_record(row, names, label_field) for row in rows]


with tempfile.TemporaryDirectory() as tmp:
    csv_path = Path(tmp) / "data.csv"
    csv_path.write_text("x1,x2,label\n1.5,60,1\n1.8,82.5,0\n", encoding="utf-8")
    json_path = Path(tmp) / "data.json"
    json_path.write_text('[{"x1": 1.5, "x2": 60, "label": 1}]', encoding="utf-8")
    print(load_records(csv_path))
    print(load_records(json_path))
```

```text
[Record(features=(1.5, 60.0), label=1), Record(features=(1.8, 82.5), label=0)]
[Record(features=(1.5, 60.0), label=1)]
```

第一列決定了特徵名稱和它們的順序。`DictReader` 和 `json.loads` 會依檔案中的順序保留鍵，而字典會保留鍵被加入的順序。JSON 標準並沒有規定物件中鍵的順序，所以 `row_to_record` 依名稱讀取每一列，順序以第一列為準。缺少標籤、缺少或多出特徵，或是未知的檔案類型，都會引發附帶訊息的 `ValueError`，讓壞掉的檔案在一開始就中止執行。`main.py` 裡還有 `save_records`，用來寫出同樣這兩種格式。

### 步驟 2：固定種子的訓練與測試切分

```python
import random


def train_test_split(items, test_fraction=0.2, seed=0):
    if not 0.0 < test_fraction < 1.0:
        raise ValueError(f"test_fraction must be between 0 and 1, got {test_fraction}")
    if len(items) < 2:
        raise ValueError(f"need at least 2 items to split, got {len(items)}")
    order = list(range(len(items)))
    random.Random(seed).shuffle(order)
    n_test = min(max(1, round(len(items) * test_fraction)), len(items) - 1)
    test = [items[i] for i in order[:n_test]]
    train = [items[i] for i in order[n_test:]]
    return train, test


items = list(range(10))
print(train_test_split(items, seed=1))
print(train_test_split(items, seed=1) == train_test_split(items, seed=1))
print(train_test_split(items, seed=2)[1])
print(items)
```

```text
([9, 7, 5, 3, 0, 4, 1, 2], [6, 8])
True
[5, 9]
[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
```

`random.Random(seed)` 建立一個私有的亂數產生器。`random.seed(seed)` 則是重設所有模組共用的那一個全域產生器，所以其他函式庫裡的某次呼叫就可能改變你的序列。課程中有 100 個課程檔案呼叫 `random.seed`，96 個建立 `random.Random`。新程式碼請使用私有的產生器。

這個函式打亂的是一個索引串列，所以輸入的串列保持不變。同樣的種子永遠給出同樣的切分。兩邊至少各保留一個項目，所以少於 2 個項目的串列會引發 `ValueError`。在任何會從資料中學習的步驟（例如標準化）之前，先切分資料。在除錯與效能分析那一課，我們看過訓練資料與測試資料重疊，會讓測試分數過高。

### 步驟 3：小批次產生器

```python
from itertools import islice


def batches(items, batch_size, drop_last=False):
    if batch_size < 1:
        raise ValueError(f"batch_size must be at least 1, got {batch_size}")
    return _batch_iter(iter(items), batch_size, drop_last)


def _batch_iter(iterator, batch_size, drop_last):
    while True:
        batch = list(islice(iterator, batch_size))
        if not batch or (drop_last and len(batch) < batch_size):
            return
        yield batch


print(list(batches(range(10), 4)))
print(list(batches(range(10), 4, drop_last=True)))
squares = (i * i for i in range(7))
print([len(b) for b in batches(squares, 3)])

for epoch in range(2):
    sizes = [len(b) for b in batches(range(10), 4)]
    print(f"epoch {epoch}: {sizes}")
```

```text
[[0, 1, 2, 3], [4, 5, 6, 7], [8, 9]]
[[0, 1, 2, 3], [4, 5, 6, 7]]
[3, 3, 1]
epoch 0: [4, 4, 2]
epoch 1: [4, 4, 2]
```

`islice` 從迭代器中最多取出 `batch_size` 個項目。`batches` 只需要 `iter()`，所以它接受串列、檔案以及其他產生器。當長度不是批次大小的倍數時，最後一個批次會比較小。`drop_last=True` 會移除這個批次，適用於需要固定批次形狀的模型。

工作拆成兩個函式，是因為產生器函式在第一次 `next()` 之前不會執行任何程式碼。如果把檢查放在產生器裡，`batches(data, 0)` 會在不報錯的情況下回傳，錯誤要等到之後，才從訓練迴圈內部冒出來。外層函式是普通函式，所以它會立刻檢查引數。epoch 迴圈在每個 epoch 都重新呼叫 `batches()`，因為產生器只會給出一次它的項目。

### 步驟 4：向量數學與標準化器

```python
import math


def dot(a, b):
    return sum(x * y for x, y in zip(a, b, strict=True))


def mean(values):
    if not values:
        raise ValueError("mean() needs at least one value")
    return sum(values) / len(values)


def std(values):
    mu = mean(values)
    return math.sqrt(sum((v - mu) ** 2 for v in values) / len(values))


def make_standardizer(rows):
    columns = list(zip(*rows))
    means = [mean(c) for c in columns]
    scales = [s if s > 0 else 1.0 for s in (std(c) for c in columns)]

    def standardize(row):
        return [(v - m) / s for v, m, s in zip(row, means, scales, strict=True)]

    return standardize


print(dot([1.0, 2.0, 3.0], [4.0, 5.0, 6.0]))
values = [2.0, 4.0, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0]
print(mean(values), std(values))

train_rows = [(1.0, 100.0), (2.0, 300.0), (3.0, 500.0)]
standardize = make_standardizer(train_rows)
print([[round(v, 3) for v in standardize(r)] for r in train_rows])
print([round(v, 3) for v in standardize((4.0, 700.0))])
```

```text
32.0
5.0 2.0
[[-1.225, -1.225], [0.0, 0.0], [1.225, 1.225]]
[2.449, 2.449]
```

加上 `strict=True` 後，當兩個向量長度不同時，`zip` 會引發 `ValueError`。沒有它的話，`zip` 會在較短的輸入結束時停下，在不報錯的情況下回傳錯誤的答案。`strict` 引數需要 Python 3.10 或更新版本。

`std` 除以 `n`，所以它給出的是母體標準差，和 `statistics.pstdev` 一樣。當你要從樣本估計更大母體的離散程度時，請改除以 `n - 1`。

`make_standardizer` 是一個閉包。它只從訓練資料列計算一次平均值與標準差，由 `standardize` 保存下來。你把同一個函式套用到測試資料列上，所以測試資料不會影響這些統計量。常數欄位的標準差是 0，所以標準化器對它使用 1 作為縮放值。

### 步驟 5：完整執行一次

`code/main.py` 把這些元件串起來。它從兩個群集產生 400 筆紀錄，存成 CSV 和 JSON，再把兩個檔案載入回來。接著它切分紀錄，在訓練切分上擬合標準化器，並以每批 48 筆計算各類別的質心。

最近質心分類器儲存每個類別的平均特徵向量，並預測平均值最接近輸入的那個類別。`fit_centroids` 一次累加一個批次的資料列，所以它從不需要把整個訓練集放進記憶體。`predict` 使用帶 `key=` 函式的 `min()` 來找出最近的質心。

```bash
python3 phases/00-setup-and-tooling/13-python-for-ai-engineering/code/main.py
npx tsx phases/00-setup-and-tooling/13-python-for-ai-engineering/code/main.ts
```

```text
Python for AI engineering: a standard-library toolkit
data     400 records, CSV and JSON load back unchanged: True
split    320 train, 80 test, records in both: 0
batches  size 48: [48, 48, 48, 48, 48, 48, 32]
scale    train feature means after standardizing: [0.0, 0.0]
model    nearest-centroid test accuracy: raw 0.86, standardized 0.89
speed    dot product of 200,000 floats, best of 5:
           index loop         6.60 ms
           zip generator      5.93 ms
           map + mul          2.89 ms
memory   peak bytes to sum 100,000 squares:
           list              4,000,616
           generator               472
```

這兩個特徵的尺度差很多。第二個特徵的離散程度是第一個的十倍，所以它主宰了原始距離，原始準確率也因此較低。你的速度與記憶體數字會和這裡的不同。

### 步驟 6：量測速度與記憶體

```python
import operator
import random
import time
import tracemalloc


def dot_index_loop(a, b):
    total = 0.0
    for i in range(len(a)):
        total += a[i] * b[i]
    return total


def dot_zip(a, b):
    return sum(x * y for x, y in zip(a, b, strict=True))


def dot_map(a, b):
    return sum(map(operator.mul, a, b))


def best_time(fn, *args, repeat=5):
    times = []
    for _ in range(repeat):
        start = time.perf_counter()
        fn(*args)
        times.append(time.perf_counter() - start)
    return min(times)


def peak_bytes(fn):
    tracemalloc.start()
    try:
        fn()
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


rng = random.Random(0)
a = [rng.random() for _ in range(1_000_000)]
b = [rng.random() for _ in range(1_000_000)]
for fn in (dot_index_loop, dot_zip, dot_map):
    print(f"{fn.__name__:15} {best_time(fn, a, b) * 1000:7.2f} ms")

print(peak_bytes(lambda: sum([i * i for i in range(100_000)])))
print(peak_bytes(lambda: sum(i * i for i in range(100_000))))
```

`best_time` 回報多次執行中最快的一次。機器上的其他程式只會增加時間，所以最小值最接近真正的成本。`timeit` 模組的文件也給出同樣的建議。

在我們使用 Python 3.11 的測試筆電上，索引迴圈花了約 33 ms，zip 版本約 30 ms，`map` 版本約 14 ms。三者做的算術完全相同。`map` 版本比較快，是因為 `map` 與 `operator.mul` 都是用 C 寫的，所以每個元素要執行的位元組碼指令比較少。記憶體數字重現了前面那張圖：串列約 4 MB，產生器不到 1 KB。

## 框架應用

### 標準函式庫的版本

你做出來的大部分元件，標準函式庫都有經過測試的版本。

| 你做的 | 標準函式庫 | 備註 |
|-----------|------------------|------|
| `mean`、`std` | `statistics.fmean`、`statistics.pstdev` | 測試會拿它們來比對 |
| `dot` | `math.sumprod` | Python 3.12 或更新版本 |
| `batches` | `itertools.batched` | Python 3.12 或更新版本，給出的是元組 |
| `best_time` | `timeit.repeat` | 還會在執行期間關閉垃圾回收 |
| `peak_bytes` | `tracemalloc` | 同一個模組，另有快照與逐行統計 |

```python
import statistics
import sys

values = [2.0, 4.0, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0]
print(statistics.fmean(values), statistics.pstdev(values))

if sys.version_info >= (3, 12):
    import math
    from itertools import batched

    print(math.sumprod([1.0, 2.0, 3.0], [4.0, 5.0, 6.0]))
    print(list(batched(range(10), 4)))
```

```text
5.0 2.0
32.0
[(0, 1, 2, 3), (4, 5, 6, 7), (8, 9)]
```

課程支援 Python 3.11，所以 `main.py` 使用自己的 `dot` 與 `batches`。在 Python 3.11 上，這個區塊只會印出第一行。

### 用編譯過的陣列做同樣的數學

在 Python 環境那一課建立的虛擬環境裡安裝 NumPy，例如用 `uv pip install numpy`。課程程式碼和測試都不需要它。

```python
import time

import numpy as np

n = 1_000_000
rng = np.random.default_rng(0)
a = rng.random(n)
b = rng.random(n)
a_list, b_list = a.tolist(), b.tolist()

start = time.perf_counter()
slow = sum(x * y for x, y in zip(a_list, b_list))
python_ms = (time.perf_counter() - start) * 1000

start = time.perf_counter()
fast = float(a @ b)
numpy_ms = (time.perf_counter() - start) * 1000

print(f"pure Python {python_ms:8.2f} ms")
print(f"NumPy       {numpy_ms:8.2f} ms")
print(f"difference  {abs(slow - fast):.1e}")
print(a.dtype, a.itemsize, a.nbytes)
```

在我們的測試筆電上，NumPy 花不到 1 ms，純 Python 版本約 30 ms。兩個結果在最後幾位數有差異，因為兩個版本把乘積相加的順序不同。浮點數加法換了順序，結果就會有些微差異。

NumPy 比較快有三個原因：

- 陣列把原始的 `float64` 數值（每個 8 位元組）存放在同一塊記憶體裡。浮點數串列的每個值，則需要一個 8 位元組的指標，加上一個 24 位元組的浮點數物件。
- 迴圈在編譯過的程式碼裡執行。NumPy 對整個陣列只檢查一次資料型別，也不會替每個元素建立 Python 物件。
- 數值在記憶體中緊鄰排列，讓 NumPy 能使用 SIMD 指令，一條指令就能處理好幾個值。

對非常小的陣列來說，一次 NumPy 呼叫的固定成本，可能比一段短短的 Python 迴圈還高。練習 4 會找出在你的機器上，NumPy 從多大的尺寸開始變快。

### 廣播

廣播讓 NumPy 能結合不同形狀的陣列，你的程式碼裡不需要寫迴圈。這個區塊做的事情，和步驟 4 的 `make_standardizer` 相同。

```python
import numpy as np

X = np.array([[1.0, 100.0], [2.0, 300.0], [3.0, 500.0]])
mu = X.mean(axis=0)
sigma = X.std(axis=0)
Z = (X - mu) / sigma
print(X.shape, mu.shape, Z.shape)
print(Z.round(3))

norms = np.sqrt((X ** 2).sum(axis=1, keepdims=True))
print(norms.shape, (X / norms).shape)
```

```text
(3, 2) (2,) (3, 2)
[[-1.225 -1.225]
 [ 0.     0.   ]
 [ 1.225  1.225]]
(3, 1) (3, 2)
```

NumPy 從最後一個維度往前，逐一比較兩個形狀。兩個維度相等，或其中一個是 1 時，就是相容的。缺少的前導維度視為 1。大小為 1 的維度會沿著較大的維度重複使用，NumPy 不會複製資料。

| `X` 的形狀 | 另一個陣列的形狀 | 結果 |
|--------------|--------------------------|--------|
| `(3, 2)` | `(2,)`，各欄平均值 | `(3, 2)` |
| `(3, 2)` | `(3, 1)`，加上 `keepdims=True` 的各列範數 | `(3, 2)` |
| `(3, 2)` | `(3,)`，沒有 `keepdims` 的各列範數 | `ValueError` |

最後一列是常見的錯誤。NumPy 拿結尾的 2 去比 3，兩者都不是 1。當你沿著列做歸約，再把結果和原本的陣列結合時，請保留 `keepdims=True`。

## 產出交付

這一課產出 `outputs/prompt-python-review.md`。它是一份審查提示詞，用於 AI 與資料專案中的 Python 程式碼。給它一個檔案或一份 diff，它會檢查程式碼中本課談到的慣用寫法與無聲錯誤：

- 共用的參照與可變的預設引數
- 已經用完、卻又被第二個 epoch 讀取的產生器
- 沒有設定種子，或只設定了全域種子的亂數
- 來自測試切分的統計量
- 對大型數值陣列跑的純 Python 迴圈

它會為每個發現回報位置、問題與修正方式。

## 練習

1. 執行 `main.py` 中的 `run_demo(seed=8)`。找出哪些輸出行改變了、哪些保持不變。解釋為什麼切分大小保持不變。
2. 用純 Python 寫出 `median(values)`。在奇數長度與偶數長度的串列上，拿它和 `statistics.median` 比對。
3. 寫出 `stream_records(path)`，一個從 CSV 檔案一次 yield 一筆 `Record` 的產生器。做一個 200,000 列的檔案，用 `tracemalloc` 比較 `stream_records` 與 `load_records` 的記憶體峰值。
4. 分別用純 Python 和 NumPy 寫出 `matvec(matrix, vector)`。用 `best_time` 量測兩者在尺寸 4、64 和 1024 下的表現，找出在你的機器上 NumPy 從哪個尺寸開始變快。
5. 寫出「核心概念」中的語法結構掃描。對 `phases/*/*/code/*.py` 中的每個檔案使用 `ast.parse` 與 `ast.walk`。計算含有 `ast.ListComp`、`ast.Yield` 與 `ast.With` 的檔案數，並和表格中的數字比較。

### 提示

**練習 1。** 從 `code/main.py` import `run_demo`，分別用 `seed=7` 和 `seed=8` 呼叫它，再用 `format_report` 印出兩個結果。來自隨機資料的值會改變；切分大小只取決於 `n` 和 `test_fraction`，所以保持不變。

**練習 2。** 先排序串列的副本，奇數長度取中間的項目，偶數長度取中間兩個項目的平均值。在 `[3, 1, 2]` 和 `[4, 1, 3, 2]` 這類串列上，把你的結果和 `statistics.median` 比對；兩者必須給出相同的數字。

**練習 3。** 閱讀 `code/main.py` 中的 `load_records`，保留它的解析步驟，但改成 `yield` 每一筆 `Record`，而不是附加到串列裡。用 `save_records` 搭配 `make_dataset(200_000)` 產生檔案，再比較 `peak_bytes(lambda: load_records(path))` 與 `peak_bytes(lambda: sum(1 for _ in your_generator(path)))`。產生器必須在這個可呼叫物件內被消耗完，否則 `peak_bytes` 只會量到建立它的成本。它回報的峰值必須小得多。

**練習 4。** 純 Python 版本以 `dot` 為範本，對每一列呼叫一次；NumPy 版本則用 `np.array(matrix) @ np.array(vector)`。用 `best_time` 替兩者計時，每個尺寸印出一列表格；比較時間之前，兩個結果必須相等。

**練習 5。** 用 `Path.read_text` 讀取每個檔案，用 `ast.parse` 解析，再用 `any(isinstance(node, ast.ListComp) for node in ast.walk(tree))` 測試某一種語法結構。每個檔案只算一次，因為「核心概念」中的表格計算的是檔案數。

## 關鍵術語

| 術語 | 大家怎麼說 | 實際上是什麼 |
|------|----------------|----------------------|
| 可迭代物件（Iterable） | 「可以拿來跑迴圈的東西」 | `iter()` 能接受的物件，例如串列、檔案或產生器 |
| 迭代器（Iterator） | 「一個游標」 | 一個物件，它的 `__next__` 方法每次呼叫回傳一個項目，到結尾時引發 `StopIteration` |
| 產生器（Generator） | 「惰性串列」 | 由 `yield` 函式或產生器運算式得到的迭代器。它在被要求時才產生每個項目，而且只能跑一次。 |
| 推導式（Comprehension） | 「一行寫完的迴圈」 | 從可迭代物件建出串列、字典或集合的運算式，可選擇性地加上篩選條件 |
| 閉包（Closure） | 「函式裡的函式」 | 保留了建立它的那個函式中變數的函式 |
| Dataclass | 「一個 struct」 | 由 Python 根據有型別註記的欄位，替它寫好 `__init__`、`__repr__` 與 `__eq__` 方法的類別 |
| 情境管理器（Context manager） | 「一個 with 區塊」 | 在 `with` 區塊開始時執行設定程式碼、結束時執行清理程式碼的物件，即使發生例外也一樣 |
| 種子（Seed） | 「那個亂數」 | 偽亂數產生器的起始值。相同的種子給出相同的序列。 |
| 向量化程式碼（Vectorized code） | 「很快的程式碼」 | 對整個陣列套用單一運算的程式碼，讓編譯過的程式碼去跑迴圈 |
| 廣播（Broadcasting） | 「自動對齊形狀」 | NumPy 結合不同形狀陣列的規則：重複使用大小為 1 的維度，不複製資料 |

## 延伸閱讀

- [The Python Tutorial: Data Structures](https://docs.python.org/3/tutorial/datastructures.html)：串列、元組、集合、字典與推導式。
- [The Python Tutorial: Classes](https://docs.python.org/3/tutorial/classes.html)：作用域、類別、迭代器與產生器。
- [dataclasses](https://docs.python.org/3/library/dataclasses.html)：這個裝飾器的所有選項，包括 `frozen` 與 `field`。
- [collections](https://docs.python.org/3/library/collections.html)：`Counter`、`defaultdict`、`deque` 以及其他容器型別。
- [itertools](https://docs.python.org/3/library/itertools.html)：`islice`、`chain`、`product`、`batched`，以及組合它們的範例做法。
- [Sorting Techniques](https://docs.python.org/3/howto/sorting.html)：key 函式、穩定排序，以及依多個鍵排序。
- [timeit](https://docs.python.org/3/library/timeit.html)：如何量測小段程式碼，以及為什麼要回報最小值。
- [random](https://docs.python.org/3/library/random.html)：全域產生器、`random.Random` 實例與可重現性。
- [PEP 255: Simple Generators](https://peps.python.org/pep-0255/)：加入 `yield` 的提案，附有其設計理由。
- [NumPy: Broadcasting](https://numpy.org/doc/stable/user/basics.broadcasting.html)：完整的形狀規則，附圖說明。
- [Harris et al., Array programming with NumPy, Nature 585, 2020](https://doi.org/10.1038/s41586-020-2649-2)：NumPy 陣列的設計，以及它之所以快的原因。
