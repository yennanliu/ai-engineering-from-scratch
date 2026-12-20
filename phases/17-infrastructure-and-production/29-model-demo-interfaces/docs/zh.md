# 模型示範介面 —— 從一個函式到可分享的應用

> 一個模型示範只有一份契約：一個輸入、一次模型呼叫、一個輸出。分享連結之前，先替每一部分設下上限。

**類型：** 實作
**程式語言：** Python, TypeScript
**先修單元：** 階段 11 · 13（建構生產級 LLM 應用）、階段 17 · 08（推論指標）、階段 17 · 19（AI 閘道）
**時間：** 約 90 分鐘

## 學習目標

- 寫下一個示範的輸入、模型呼叫與輸出契約，並替每一部分設下上限。
- 只用標準函式庫建構一個 HTTP 應用，包含一個 HTML 頁面、一個 JSON 端點，以及一個 Server-Sent Events 端點。
- 依成本高低的順序驗證輸入，並回傳能告訴使用者下一步該怎麼做的 JSON 錯誤。
- 用每用戶端一個權杖桶、每日用量上限，以及可選的存取權杖來保護公開示範。
- 寫出不保留任何輸入文字、也不保留用戶端位址的請求日誌。
- 比較標準函式庫版的示範與兩個框架版本，並說出哪些訊號代表示範必須變成產品。

## 問題所在

你的模型在 notebook 裡能跑。現在有位審查者想試十筆輸入，有位客戶想在手機上看一個結果。他們兩個都不會打開你的 notebook。

notebook 的儲存格沒有輸入上限，也沒有進度顯示。它的錯誤是只有你看得懂的堆疊追蹤。它還用著你的憑證、花著你的預算。如果你原封不動把這個儲存格放到公開網址後面，可以預期會出現這類故障：

- 使用者貼上一份 40,000 字元的文件。模型呼叫跑了一分鐘，然後以一段堆疊追蹤失敗收場。
- 一個腳本在一分鐘內送出 500 個請求。每個請求都是一次付費的模型呼叫。
- 頁面八秒鐘都沒有任何反應，於是使用者又按了四次按鈕。
- 伺服器日誌保留了每一筆輸入，包括那筆含有客戶帳號的輸入。

示範介面只要少量程式碼就能防住這些故障。本課用 Python 標準函式庫建構一個，讓你看見每個部分。接著用兩個熱門框架做出同一個示範，並比較兩者各自預設會做什麼。

## 核心概念

### 示範就是一份契約

每個示範都有三個部分。輸入是使用者能送出的東西。模型呼叫把輸入變成輸出。輸出是使用者看到的東西，而這也包括錯誤。

寫頁面之前，先把契約寫下來：

| 部分 | 要回答的問題 | 本課的答案 |
|------|--------------------|-----------------------|
| 輸入 | 什麼型別、多大、哪些字元？ | 1 到 500 個字元的字串，不含控制字元 |
| 模型呼叫 | 一次呼叫要多久、花多少錢？ | 一個玩具關鍵字模型，不到一毫秒就跑完，不花錢 |
| 輸出 | 成功與失敗時使用者各看到什麼？ | 一個標籤、一個分數和一段回覆，或一個附提示的 JSON 錯誤 |

notebook 對這三個部分都沒有上限。示範替每一部分設下上限，而伺服器對每個用戶端都套用這些上限。

```mermaid
flowchart LR
  Page[HTML form] --> Size[Body size check]
  Size --> Token[Access token check]
  Token --> Bucket[Token bucket per client]
  Bucket --> Valid[Input validation]
  Valid --> Cap[Daily usage cap]
  Cap --> Model[Model call]
  Model --> Reply[JSON reply or token events]
  Size -.->|413| Err[JSON error with a hint]
  Token -.->|401| Err
  Bucket -.->|429| Err
  Valid -.->|422| Err
  Cap -.->|503| Err
```

這些檢查依成本高低的順序執行。一個不良請求會在它第一個沒通過的檢查就停下，所以幾乎不花伺服器任何成本。模型呼叫排在最後，因為它是唯一要花錢的步驟。

### 在模型執行前先驗證

瀏覽器可以在送出任何東西之前先檢查輸入。文字區塊上的 `maxlength` 與 `required` 屬性不需要任何網路呼叫就能給使用者回饋。這些檢查只幫得了誠實的使用者。任何用戶端都能繞過頁面直接送請求，所以伺服器要把每項檢查重做一遍。

把伺服器端的檢查依成本排序：

1. 讀 `Content-Length` 標頭。在讀取主體之前，就拒絕超過上限的主體。
2. 解析 JSON 主體。拒絕不是 JSON 物件的主體。
3. 檢查欄位。拒絕空白文字、超過上限的文字，以及控制字元。
4. 只對通過每一項檢查的請求花一次模型呼叫。

| 沒通過的檢查 | HTTP 狀態碼 | 錯誤代碼 |
|--------------|-------------|------------|
| 沒有 `Content-Length` 標頭 | 411 Length Required | `length_required` |
| `Content-Length` 不是數字 | 400 Bad Request | `bad_length` |
| 主體超過 4,096 位元組 | 413 Content Too Large | `body_too_large` |
| 主體在收到 `Content-Length` 位元組數之前就中斷 | 408 Request Timeout | `request_timeout` |
| 內容類型不是 JSON | 415 Unsupported Media Type | `unsupported_media_type` |
| 主體不是 JSON 物件 | 400 Bad Request | `bad_json` |
| 文字缺少、空白、過長，或含有控制字元 | 422 Unprocessable Content | `missing_text`、`empty_text`、`text_too_long`、`control_characters` |

RFC 9110 定義了這些狀態碼與它們的名稱。

範例也是輸入設計的一部分。範例讓使用者看到好的輸入長什麼樣子，也讓審查者按一下就能測試。每個輸出類別挑一個範例。這個示範有一個正面、一個負面、一個中性的範例。

### 讓人看到模型正在運作

一次模型呼叫可能要好幾秒。沒有回饋的話，使用者分不出是模型慢還是頁面壞了。看不到任何變化的使用者可能會再按一次，伺服器就收到第二個付費請求。

本課的頁面提供四種回饋：

- 請求執行期間停用送出按鈕。
- 顯示經過時間，每 100 毫秒更新一次。
- 第一個詞元到達時，顯示到第一個詞元的時間。
- 請求結束時顯示總時間。

在學[推論指標](../../08-inference-metrics-goodput/)時，到第一個詞元的時間（TTFT）是一項伺服器指標。示範頁面把同一個數字顯示給使用者看，只是在瀏覽器裡量測。

### 以串流送出輸出

語言模型一次產生一個詞元的回覆。如果伺服器等到最後一個詞元，使用者就得等完整的生成結束。如果伺服器在每個詞元準備好時就送出，使用者在第一個詞元之後就能開始閱讀。

Server-Sent Events（SSE）是做這件事的標準格式。回應的內容類型是 `text/event-stream`。每個事件是一組 `event:` 與 `data:` 行，以一個空白行結束該事件。WHATWG HTML 標準定義了這個格式。

```text
event: token
data: {"index":0,"text":"Label:"}

event: token
data: {"index":1,"text":" positive."}

event: done
data: {"label":"positive","score":1.0,"tokens":11}
```

瀏覽器有個用於 SSE 的 `EventSource` 介面，但它只會送 GET 請求。GET 請求會把輸入放進 URL，而網頁伺服器與代理伺服器會把 URL 寫進存取日誌。所以這個示範改送一個帶 JSON 主體的 POST 請求。頁面用 `fetch()` 與 `response.body.getReader()` 讀取回應，並自己解析事件格式。

串流有一個單一 JSON 回覆沒有的問題。伺服器在第一個詞元之前就送出狀態碼 200。如果模型在那之後失敗，伺服器已經無法改變狀態碼。所以伺服器在串流裡送出一個 `error` 事件，頁面再把那個事件顯示為錯誤。

在建構[生產級 LLM 應用](../../../11-llm-engineering/13-production-app/)時，是框架替你透過 SSE 送出詞元。本課則親手寫出同一個協定，讓你看到伺服器送出的每一行。

### 寫出使用者能據以行動的錯誤

錯誤訊息有兩項任務：告訴使用者發生了什麼事，以及告訴使用者下一步該做什麼。對陌生人來說，堆疊追蹤兩項都做不到。

這個示範裡的每個錯誤都有相同的 JSON 形狀：

```json
{
  "error": {
    "code": "text_too_long",
    "message": "The text has 812 characters. The limit is 500.",
    "hint": "Shorten the text to 500 characters or fewer.",
    "request_id": "a8f3c2b435e3"
  }
}
```

- `code` 是一個穩定的名稱。用戶端程式碼與測試拿它來比對。
- `message` 陳述事實，附上使用者需要的數字。
- `hint` 給使用者一個動作。
- `request_id` 把使用者回報連到一筆日誌紀錄。

RFC 9457 為 HTTP API 定義了一種標準錯誤格式，稱為 problem details。這個示範為了同樣的目的，用了一個更小的形狀。當其他團隊會呼叫你的 API 時，就用 RFC 9457。

### 安全地分享公開示範

公開連結改變了誰能送請求。替每項風險規劃一項控制：

| 風險 | 這個示範的控制 | 面向更大受眾的控制 |
|------|----------------------|-------------------------------|
| 單一用戶端送太多請求 | 每用戶端一個權杖桶，回 429 加 `Retry-After` | 登入後的每使用者限制 |
| 陌生人找到連結 | `Authorization` 標頭裡可選的存取權杖 | 透過身分提供者做單一登入 |
| 總成本無上限地增長 | 每日用量上限，回 503 加 `Retry-After` | 在模型供應商端設定支出上限與警報 |
| 非常大或不尋常的輸入 | 主體大小上限、文字長度上限、控制字元檢查 | 對輸入與輸出做內容審核 |
| 日誌保留了私人輸入 | 紀錄只存輸入長度與用戶端的帶金鑰雜湊 | 日誌的保留期限與存取控制 |

權杖桶用兩個數字。容量是單一用戶端能送出的最大突發量。補充速率是長期的請求速率。每個請求取走一個權杖，而桶子會持續補充，直到容量為止：

```text
tokens = min(capacity, tokens + refill_rate * seconds_since_last_request)
accept the request if tokens >= 1, then subtract 1
```

桶子空了，伺服器就回 `429 Too Many Requests`。RFC 6585 定義了狀態碼 429，並允許伺服器加上 `Retry-After` 標頭。這個示範一律加上這個標頭，值是到下一個權杖為止的秒數。頁面讀取這個標頭，並在這段時間內停用按鈕。

這個示範用用戶端 IP 位址當作桶子的鍵。在反向代理後面，每個請求都來自代理的位址，所以所有使用者共用一個桶子。這種情況下，要從你自己的代理所設定的標頭讀取用戶端位址。不要信任來自其他任何來源的那個標頭，因為用戶端可以在裡面放任何值。

在學 [AI 閘道](../../19-ai-gateways/)時，閘道是逐租戶套用速率限制。示範需要同樣的控制，只是規模較小。速率限制管得住每個用戶端，但管不住總量。一百個各自都在限制以內的用戶端，加起來仍然可以把整個預算用光。用量上限則計算一天內所有的模型呼叫，在達到固定次數後拒絕後續呼叫。

日誌和輸入一樣需要小心。預設的 `http.server` 處理器會把用戶端 IP 位址與請求行寫到標準錯誤輸出。如果輸入在 URL 裡，輸入就會進到日誌。這個示範取代了那行日誌。每個請求寫一筆紀錄，內容是路由、狀態碼、錯誤代碼、延遲與輸入長度。用戶端位址變成一個帶金鑰的雜湊，所以你能計算每個用戶端的請求數，而不必儲存位址。

告訴使用者你保留了什麼。示範頁面註明伺服器只保留文字的長度，從不保留文字本身。

### 示範何時變成產品

示範在單一行程裡，以短暫的工作階段服務一群已知的人。以下訊號告訴你，示範現在已經是產品了：

- 團隊以外的人每週都在用。
- 有人要求可用時間目標，或回報了一次服務中斷。
- 使用者要求登入、儲存結果，或查看歷史紀錄。
- 每週的模型成本成了預算裡的一個項目。
- 輸入包含受合約或法律規範的資料。

| 特性 | 示範 | 產品 |
|----------|------|---------|
| 使用者 | 已知的人，短暫的工作階段 | 未知的人，每天使用 |
| 狀態 | 無 | 帳號、歷史紀錄、已儲存的結果 |
| 可用性 | 盡力而為，單一行程 | 書面目標、副本、一位值班負責人 |
| 成本控制 | 一個每日用量上限 | 每使用者配額與計費 |
| 可觀測性 | 每個請求一筆日誌紀錄 | 追蹤、指標與警報 |

看到這些訊號時，就把示範搬到生產級 LLM 應用那一課的生產堆疊上。那套堆疊加上了真正的身分驗證、備援模型、追蹤，以及每使用者的成本追蹤。

```figure
demo-token-bucket
```

## 動手實作

程式碼只有一個檔案 `code/main.py`，除了標準函式庫之外沒有任何相依套件。先跑自我測試：

```bash
python3 code/main.py
npx tsx code/main.ts
```

自我測試會檢查驗證器、權杖桶、串流格式，以及一次真實的 HTTP 往返。它在一個空閒的埠上啟動伺服器，送出三個請求，停止伺服器，然後結束。只有在需要用瀏覽器時才啟動伺服器：

```bash
python3 code/main.py --serve
npx tsx code/main.ts --serve
```

在瀏覽器打開 `http://127.0.0.1:8000`。按 Ctrl+C 停止伺服器。

### 步驟 1：模型呼叫

這個模型是一個玩具關鍵字計數器。它把文字標記為正面、負面或中性，也會產生一段簡短的回覆，一次一個詞元。

```python
def classify(text):
    words = WORD_RE.findall(text.lower())
    positive = sum(1 for word in words if word in POSITIVE)
    negative = sum(1 for word in words if word in NEGATIVE)
    score = (positive - negative) / max(1, positive + negative)
    if score > 0:
        label = "positive"
    elif score < 0:
        label = "negative"
    else:
        label = "neutral"
    return {"label": label, "score": round(score, 3), "positive_cues": positive,
            "negative_cues": negative, "words": len(words)}


def generate(text):
    result = classify(text)
    reply = (
        f"Label: {result['label']}. Positive cues: {result['positive_cues']}. "
        f"Negative cues: {result['negative_cues']}. Words read: {result['words']}."
    )
    parts = reply.split(" ")
    yield parts[0]
    for part in parts[1:]:
        yield " " + part
```

真正的模型只會取代 `generate`，其他都不動。把 API 呼叫或本機模型放進它裡面。保持函式簽章不變：放進一個字串，吐出詞元。驗證器、各項上限與頁面都維持原樣。

### 步驟 2：驗證與錯誤回應

一個例外類別承載所有錯誤。它持有 HTTP 狀態碼、一個穩定的代碼、一則訊息、一個提示，以及可選的回應標頭。

```python
class DemoError(Exception):
    def __init__(self, status, code, message, hint, headers=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.hint = hint
        self.headers = dict(headers or {})


def validate_text(payload, max_chars=MAX_CHARS):
    if "text" not in payload:
        raise DemoError(422, "missing_text", 'The field "text" is missing.', 'Add a "text" field with your input.')
    text = payload["text"]
    if not isinstance(text, str):
        raise DemoError(422, "text_not_string", 'The field "text" is not a string.', "Send the input as a string.")
    text = text.strip()
    if not text:
        raise DemoError(422, "empty_text", "The text is empty.", "Type a sentence or pick an example.")
    if len(text) > max_chars:
        raise DemoError(422, "text_too_long", f"The text has {len(text)} characters. The limit is {max_chars}.",
                        f"Shorten the text to {max_chars} characters or fewer.")
    if CONTROL_RE.search(text):
        raise DemoError(422, "control_characters", "The text contains control characters.",
                        "Remove the hidden characters, then send the text again.")
    return text
```

驗證器會先移除前後的空白。只有空格的文字因此會以空白文字失敗，而提示會告訴使用者該輸入什麼。`check_body_size` 與 `parse_json_body` 用同樣的模式處理 411、413、415 與 400 的情況。`error_body` 把任何 `DemoError` 轉成核心概念一節裡的 JSON 形狀。

### 步驟 3：權杖桶

```python
class TokenBucket:
    def __init__(self, capacity, refill_per_second, now):
        if capacity < 1:
            raise ValueError("capacity must be at least 1")
        if refill_per_second <= 0:
            raise ValueError("refill_per_second must be positive")
        self.capacity = float(capacity)
        self.refill_per_second = float(refill_per_second)
        self.tokens = float(capacity)
        self.updated = now

    def take(self, now, cost=1.0):
        elapsed = max(0.0, now - self.updated)
        self.tokens = min(self.capacity, self.tokens + elapsed * self.refill_per_second)
        self.updated = now
        if self.tokens >= cost:
            self.tokens -= cost
            return 0.0
        return (cost - self.tokens) / self.refill_per_second
```

`take` 接受請求時回傳 0.0；否則回傳桶子要再過幾秒才有足夠的權杖。伺服器把這個值無條件進位，放在 `Retry-After` 裡送出。

`RateLimiter` 在一個 `OrderedDict` 裡替每個用戶端保留一個桶子。有一把鎖保護這個字典，因為 `ThreadingHTTPServer` 會在各自的執行緒裡處理每個請求。當字典的項目超過 `max_clients` 個時，限制器會移除最久沒有請求的那個用戶端。被移除的用戶端在下一次請求時會拿到一個全滿的桶子。把 `max_clients` 設得比你預期的活躍用戶端數量更高。

限制器接受一個 `clock` 參數。測試傳入一個 `FakeClock`，所以測試可以不用等待就把時間往前推十秒。`UsageCap` 用同樣的時鐘模式計算每日總量。它以 86,400 秒的固定視窗計算呼叫次數，次數滿了就回傳距離下一個視窗還有幾秒。

### 步驟 4：串流

```python
def sse_event(event, data):
    payload = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    return f"event: {event}\ndata: {payload}\n\n".encode("utf-8")


def stream_events(text, generate_fn=generate, delay=0.0, sleep=time.sleep):
    count = 0
    try:
        for token in generate_fn(text):
            yield sse_event("token", {"index": count, "text": token})
            count += 1
            if delay:
                sleep(delay)
    except Exception:
        yield sse_event("error", MODEL_ERROR)
        return
    result = classify(text)
    yield sse_event("done", {"label": result["label"], "score": result["score"], "tokens": count})
```

`json.dumps` 會把字串裡的換行寫成 `\n` 這兩個字元。所以每個事件都只有一行 data，裡面沒有原始換行。資料裡的原始換行會破壞事件格式。

產生器會接住模型的失敗並送出一個 `error` 事件，因為伺服器已經送出了狀態行。`delay` 與 `sleep` 參數讓串流放慢給瀏覽器看，同時讓測試保持快速。

### 步驟 5：請求處理器

`DemoHandler` 繼承 `BaseHTTPRequestHandler`。POST 處理器依核心概念一節的順序執行各項檢查：

```python
def do_POST(self):
    app = self.server.app
    request_id = uuid.uuid4().hex[:12]
    client_id = self.client_address[0]
    started = time.perf_counter()
    route = self.path if self.path in self.routes else "other"
    status, code, chars = 200, None, 0
    try:
        declared = self.headers.get("Content-Length")
        try:
            if route == "other":
                raise DemoError(404, "not_found", "This endpoint does not exist.",
                                "Send requests to /api/predict or /api/stream.")
            size = check_body_size(declared, app.config.max_body_bytes)
        except DemoError:
            self.drain(int(declared) if declared and declared.isdigit() else 0)
            raise
        try:
            body = self.rfile.read(size)
        except TimeoutError:
            self.close_connection = True
            raise DemoError(408, "request_timeout", "The request body did not arrive in time.",
                            "Send the request again with the full body.") from None
        app.admit(client_id, self.headers.get("Authorization"))
        text = app.read_text(self.headers.get("Content-Type"), body)
        chars = len(text)
        app.charge()
        if route == "/api/predict":
            self.send_json(200, predict(text), request_id)
        else:
            code = self.send_stream(text, request_id)
    except DemoError as err:
        status, code = err.status, err.code
        self.send_error_json(err, request_id)
    except TimeoutError:
        status, code = 408, "request_timeout"
        self.close_connection = True
    except Exception:
        status, code = 500, "internal_error"
        self.send_error_json(DemoError(500, "internal_error", "The server failed on this request.",
                                       "Try again. Quote the request id if you report the problem."), request_id)
    finally:
        latency_ms = (time.perf_counter() - started) * 1000
        app.log.record(request_id, route, client_id, status, chars, latency_ms, code)
```

`admit` 檢查存取權杖與權杖桶。`charge` 檢查每日上限。它最後才執行，所以只有有效的請求會計入上限。每個請求都會在 `finally` 區塊寫一筆日誌紀錄，被拒絕的請求也一樣。紀錄保留的是 `route`，從不保留原始路徑，因為路徑可能帶著含有使用者文字的查詢字串。

有四個細節能防住容易被忽略的故障：

- 處理器類別上的 `timeout = 10` 會在用戶端停止傳送時關閉連線。沒有它，一個宣告 100 位元組卻只送 10 位元組的用戶端會永遠佔住一條伺服器執行緒。處理器會送出一個帶請求 id 的 408 JSON 錯誤並關閉連線。串流開始之後的逾時只會關閉連線，因為狀態行已經送出了。
- `log_message` 不輸出任何東西就返回。這移除了包含用戶端位址與請求行的預設日誌行。
- `drain` 會讀取並丟棄被拒絕主體的最多 64 KiB。RFC 1122 規定，主機在還有未讀資料時關閉連線，TCP 會送出 reset。用戶端這時可能會收不到那個 413 回覆。
- `send_stream` 會接住 `BrokenPipeError` 並關閉產生器。使用者關掉分頁時，模型就停止，這個請求不會再多花任何成本。

`BaseHTTPRequestHandler` 預設使用 HTTP/1.0。串流主體的結尾因此就是伺服器關閉連線的那一刻。使用 HTTP/1.1 的伺服器則為了同樣的目的，以 chunked 傳輸編碼送出主體。

### 步驟 6：頁面

`render_page` 回傳一份 HTML 文件，內含一段行內樣式與一段行內腳本。頁面不載入任何外部腳本、字型或圖片。腳本像這樣讀取串流：

```javascript
const reader = response.body.getReader();
const decoder = new TextDecoder();
let buffer = "";
while (true) {
  const chunk = await reader.read();
  if (chunk.done) { break; }
  buffer += decoder.decode(chunk.value, { stream: true });
  let cut = buffer.indexOf("\n\n");
  while (cut >= 0) {
    const frame = parseFrame(buffer.slice(0, cut));
    buffer = buffer.slice(cut + 2);
    cut = buffer.indexOf("\n\n");
    if (frame.event === "token") { output.textContent += frame.data.text; }
  }
}
```

一個網路區塊可能在事件中途結束。讀取器會把不完整的部分留在 `buffer` 裡，直到空白行到達為止。

頁面用 `textContent` 寫入模型輸出，從不用 `innerHTML`。模型輸出是不受信任的文字。假設頁面把回覆當成 HTML 插入，而回覆裡含有一個帶 `onerror` 屬性的元素，那個屬性就能在使用者的瀏覽器裡執行程式碼。

伺服器也會送出一個 `Content-Security-Policy` 標頭，內容是 `default-src 'none'`。這個政策只允許一段行內腳本與一段行內樣式，以它們的 SHA-256 雜湊識別。瀏覽器會拒絕其他所有腳本，包括攻擊者注入頁面的腳本。

```python
def csp_hash(source):
    digest = hashlib.sha256(source.encode("utf-8")).digest()
    return "'sha256-" + base64.b64encode(digest).decode("ascii") + "'"
```

### 步驟 7：執行它，並試著弄壞它

啟動伺服器，然後在第二個終端機用 `curl`。對一個剛啟動的伺服器連續送出七個請求。桶子能裝五個權杖，每兩秒補充一個新權杖：

```bash
for i in 1 2 3 4 5 6 7; do
  curl -s -o /dev/null -w '%{http_code} ' -X POST http://127.0.0.1:8000/api/predict \
    -H 'Content-Type: application/json' -d '{"text": "ok"}'
done
```

```text
200 200 200 200 200 429 429
```

等十秒，然後送出一段空白文字：

```bash
curl -s -X POST http://127.0.0.1:8000/api/predict \
  -H 'Content-Type: application/json' -d '{"text": ""}'
```

```json
{"error": {"code": "empty_text", "message": "The text is empty.", "hint": "Type a sentence or pick an example.", "request_id": "e3e3599feaea"}}
```

用 `curl -N` 觀察事件串流，它會關閉輸出緩衝：

```bash
curl -N -X POST http://127.0.0.1:8000/api/stream \
  -H 'Content-Type: application/json' -d '{"text": "The screen is bright."}'
```

要強制使用存取權杖，請在啟動伺服器之前設定 `DEMO_ACCESS_TOKEN`。頁面就會顯示一個輸入權杖的欄位。

```bash
export DEMO_ACCESS_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
echo "$DEMO_ACCESS_TOKEN"
python3 code/main.py --serve
npx tsx code/main.ts --serve
```

執行測試：

```bash
python3 -m unittest discover -s code/tests -v
```

HTTP 測試在埠 0 上啟動伺服器，所以由作業系統挑一個空閒的埠。`tearDown` 會停止伺服器，並檢查它的執行緒已經結束。

## 框架應用

有兩個 Python 框架能用更少的程式碼建構同類型的示範：Gradio 與 Streamlit。下面兩個範例都從 `main.py` 匯入契約，所以驗證器與模型維持不變。執行 `main.py` 或測試都不需要任何一個框架。

### 圍繞一個函式的元件

Gradio 在一個 Python 函式外面包上網頁介面。輸入與輸出元件描述契約，而產生器函式會送出部分輸出。

```python
import os

import gradio as gr

from main import EXAMPLES, MAX_CHARS, DemoError, classify, generate, validate_text


def label_text(text):
    try:
        clean = validate_text({"text": text})
    except DemoError as err:
        raise gr.Error(f"{err.message} {err.hint}")
    label = classify(clean)["label"]
    reply = ""
    for token in generate(clean):
        reply += token
        yield reply, label


demo = gr.Interface(
    fn=label_text,
    inputs=gr.Textbox(label="Text to label", lines=5, max_length=MAX_CHARS),
    outputs=[gr.Textbox(label="Reply"), gr.Textbox(label="Label")],
    examples=list(EXAMPLES),
    flagging_mode="never",
)

if __name__ == "__main__":
    demo.queue(max_size=20).launch(auth=("demo", os.environ["DEMO_PASSWORD"]))
```

每次 `yield` 都會取代整個輸出值。所以這個函式在每一步都 yield 到目前為止的完整回覆。

分享連結之前，刻意設定好 `flagging_mode`。預設模式會顯示一個標記按鈕。使用者按下它時，Gradio 會把輸入與輸出寫進伺服器上的一個 CSV 檔。值 `"never"` 會移除這個按鈕。

`queue(max_size=20)` 限制等待中的請求數量。預設的並行上限是每個事件同時執行一次呼叫。慢的模型因此一次只服務一位使用者，直到你調高上限為止。Gradio 也會在應用啟動時建立 API 端點，讓腳本不經頁面就能呼叫這個示範。你的速率限制也必須套用到這些端點上。

### 每次輸入都重新執行的腳本

使用者每次改動一個小工具，Streamlit 就從頭到尾重新執行你整個腳本。表單會收集它的小工具值，並在使用者按下送出按鈕時一次批次送出。

```python
import streamlit as st

from main import EXAMPLES, MAX_CHARS, DemoError, classify, generate, validate_text

st.title("Toy sentiment demo")
st.caption("Do not paste private data.")

example = st.selectbox("Start from an example", ["", *EXAMPLES])
with st.form("demo"):
    text = st.text_area("Text to label", value=example, max_chars=MAX_CHARS)
    submitted = st.form_submit_button("Run model")

if submitted:
    try:
        clean = validate_text({"text": text})
    except DemoError as err:
        st.error(f"{err.message} {err.hint}")
    else:
        st.write_stream(generate(clean))
        st.write(f"Label: {classify(clean)['label']}")
```

`st.write_stream` 直接接受產生器，並在每個區塊到達時寫出它。用 `@st.cache_resource` 載入真正的模型，因為腳本在每次送出時都會重新執行。這個裝飾器讓所有工作階段共用一份模型。

### 每個選項預設會做什麼

| 需求 | 標準函式庫（本課） | Gradio | Streamlit |
|------|--------------------------------|--------|-----------|
| 表單、範例、結果區 | 你自己寫 HTML | `Interface` 從元件與 `examples` 建構出來 | `st.text_area`、`st.selectbox` 之類的小工具 |
| 輸入長度上限 | 頁面上的 `maxlength` 加上伺服器端檢查 | `Textbox` 的 `max_length` | `st.text_area` 的 `max_chars` |
| 部分輸出 | 你自己寫 SSE 與串流讀取器 | 產生器函式，每次 `yield` 取代輸出 | `st.write_stream` 搭配產生區塊的產生器 |
| 進度顯示 | 你自己寫計時器 | 輸出區上的進度顯示，由 `show_progress` 設定 | `st.write_stream` 在每個區塊到達時顯示它 |
| 給使用者的錯誤 | 帶 `code`、`message`、`hint`、`request_id` 的 JSON | `raise gr.Error(...)` 顯示訊息 | `st.error(...)` 顯示訊息 |
| 並行 | 每個請求一條執行緒，沒有上限 | 一個佇列，預設每個事件同時執行一次呼叫 | 每次互動都替該工作階段重新執行腳本 |
| 公開連結 | 你自己營運伺服器與網域 | `launch(share=True)` 給一個一週後過期的連結 | 你把應用部署到伺服器上 |
| 登入 | 一項 bearer 權杖檢查 | `launch(auth=...)` 搭配使用者名稱與密碼 | `st.login()` 搭配 OpenID Connect 提供者 |
| 速率限制與成本上限 | 權杖桶與每日上限 | 你的程式碼，用請求裡的用戶端位址 | 你的程式碼 |
| 工具寫到磁碟上的輸入 | 只有輸入長度，記在日誌裡 | 被標記的樣本寫進 CSV 檔，除非 `flagging_mode="never"` | 由你的程式碼決定 |

框架在頁面上省下最多工作：表單、範例、進度顯示與部分輸出。它們在公開連結的風險上省下的工作較少。三個版本裡，速率限制、成本上限與日誌隱私都是你的責任。標準函式庫版本把每一個部分都攤開來，讓你知道在框架裡該檢查什麼。

## 產出交付

本課產出 `outputs/skill-demo-interface-checklist.md`。給它一個模型示範的描述或它的程式碼，它會回傳一份通過／不通過的審查，涵蓋契約、回饋、錯誤，以及公開連結的各項控制。每個不通過的項目都附上一個修正方法。

## 練習

1. 把 `BUCKET_CAPACITY` 設為 2、`REFILL_PER_SECOND` 設為 1。預測那個七請求迴圈的輸出，然後執行並比對。
2. 在請求主體加一個 `language` 欄位，只接受 `"en"`。對其他任何值回傳附提示的 422 錯誤，並加上兩個測試。
3. 找一個玩具模型會標錯的句子，例如「The screen is not good.」。把它加成第四個範例，並在頁面上加一段說明這項限制的註記。
4. 在你的機器上把示範放到反向代理後面。加一個 `trust_proxy` 選項，只從代理的位址讀取 `X-Forwarded-For`。寫一個測試證明用戶端無法自己選擇桶子的鍵。
5. 把 `generate` 換成一次呼叫以串流回傳詞元的模型 API。保留驗證器、各項上限與事件格式。比較頁面上的到第一個詞元時間與伺服器日誌裡的延遲。

## 關鍵術語

| 術語 | 大家怎麼說 | 實際上是什麼 |
|------|-----------------|------------------------|
| 示範契約（Demo contract） | 「那個 UI」 | 輸入上限、模型呼叫與輸出形狀，包括錯誤 |
| 權杖桶（Token bucket） | 「一個速率限制器」 | 一個每用戶端的計數器，以固定速率補充直到容量為止。每個請求用掉一個權杖 |
| Retry-After | 「晚點再試」 | 一個回應標頭，內含秒數或日期，用戶端在那之後可以再試 |
| Server-Sent Events | 「串流」 | 一個由 `event:` 與 `data:` 行組成的 `text/event-stream` 回應，每個事件之後接一個空白行 |
| 到第一個詞元的時間（Time to first token） | 「延遲」 | 從請求到第一個詞元出現在使用者螢幕上的時間 |
| 用量上限（Usage cap） | 「預算」 | 在一個時間視窗內，對所有用戶端合計的模型呼叫總次數的上限 |
| 帶金鑰雜湊（Keyed hash） | 「匿名 ID」 | 用秘密鹽值對用戶端位址做的 HMAC。它是一個假名：任何持有鹽值的人都能測試一個已知的位址 |
| 內容安全政策（Content Security Policy） | 「CSP」 | 一個回應標頭，告訴瀏覽器這個頁面能使用哪些腳本、樣式與連線 |

## 延伸閱讀

- [Python `http.server` 文件](https://docs.python.org/3/library/http.server.html)：伺服器類別、HTTP/1.0 預設值、預設日誌行，以及這個模組不適用於生產環境的警告。
- [WHATWG HTML Standard, server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html)：事件串流格式與 `EventSource` 介面。
- [MDN, Using server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)：事件格式與瀏覽器 API 的範例。
- [MDN, Using readable streams](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams)：如何逐塊讀取 `fetch()` 回應主體。
- [MDN, Using the Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch)：帶 JSON 主體的請求，以及回應處理。
- [MDN, 429 Too Many Requests](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/429) 與 [MDN, Retry-After](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After)：速率限制的狀態碼與它的標頭。
- [MDN, Content Security Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP)：行內腳本的雜湊與 `default-src` 指令。
- [RFC 6585](https://www.rfc-editor.org/rfc/rfc6585.html)：額外的 HTTP 狀態碼，包括 429。
- [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)：HTTP 語意，包括 413、415 與 422。
- [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html)：problem details，一種用於 HTTP API 的標準 JSON 錯誤格式。
- [RFC 1122](https://www.rfc-editor.org/rfc/rfc1122.html)：主機需求，包括帶未讀資料關閉連線時的 TCP reset（第 4.2.2.13 節）。
- [Gradio, Sharing your app](https://gradio.app/guides/sharing-your-app)：分享連結、身分驗證、API 頁面與速率限制。
- [Gradio, Streaming outputs](https://gradio.app/guides/streaming-outputs)：以產生器函式做部分輸出。
- [Gradio, Interface](https://gradio.app/docs/gradio/interface)：`examples`、`flagging_mode` 與 `concurrency_limit`。
- [Gradio, Using flagging](https://gradio.app/guides/using-flagging)：被標記的樣本存在磁碟上的哪裡。
- [Streamlit, Basic concepts](https://docs.streamlit.io/get-started/fundamentals/main-concepts)：重新執行的資料流。
- [Streamlit, st.write_stream](https://docs.streamlit.io/develop/api-reference/write-magic/st.write_stream) 與 [Streamlit, Caching](https://docs.streamlit.io/develop/concepts/architecture/caching)：部分輸出，以及只載入一次的模型。
- [Streamlit, st.login](https://docs.streamlit.io/develop/api-reference/user/st.login)：透過 OpenID Connect 提供者登入。
