# 寫出保留判斷空間的規格

> 有用的規格固定住不變式與證據，同時把可逆的實作選擇留白。它是一條決策邊界，不是一份劇本。

**類型：** 學習 + 實作
**程式語言：** Python (stdlib), TypeScript
**先修單元：** 階段 14 · 50
**時間：** 約 75 分鐘

## 學習目標

- 把結果、不變式、範例、非目標與證明分開。
- 把決策標記為鎖定、有界或委派。
- 在選擇便宜又可逆的地方，保留代理的判斷空間。
- 在後果或公開行為會改變的地方，要求人工檢查點。

## 兩個糟糕的極端

規格不足的任務，是要代理去猜這個系統。規格過度的任務，是要它照抄一份可能早就錯了的設計。

有用的中間地帶是一份可執行的契約：

| 表面 | 用途 |
|---|---|
| 結果 | 可觀察的結果 |
| 不變式 | 必須永遠成立的條件 |
| 範例 | 揭露意圖的具體案例 |
| 非目標 | 刻意排除在外的相鄰行為 |
| 決策政策 | 哪些選擇是鎖定、有界或委派 |
| 證明 | 完成之前需要的證據 |

## 三種決策模式

- **鎖定：** 代理不得自行選擇。用於公開的相容性、權限、安全、不可逆的成本，或產品承諾。
- **有界：** 代理可以在明確的限制內選擇。用於搜尋預算、重試次數、允許的相依套件，或一個已知的介面家族。
- **委派：** 代理擁有這個選擇，並且必須說明理由。用於局部結構、命名、可逆的重構與實作細節。

```mermaid
flowchart LR
  D[Decision] --> C{Consequence and reversibility}
  C -->|High consequence| L[Locked]
  C -->|Known safe range| B[Bounded]
  C -->|Cheap and reversible| A[Delegated]
  L --> H[Human checkpoint]
  B --> P[Agent proposes within limits]
  A --> I[Agent implements and proves]
```

## 用範例來規定行為

範例比形容詞更能壓縮意圖。「有幫助」、「穩健」、「可上線」都不可執行。一小組正常、邊界、失敗與禁止的範例，能給建造者與查證者都一個具體的依據。

範例不能取代不變式。一個通過的案例，證明不了一條普遍的安全規則。

## 證明必須和主張相符

- 單元測試證明一個區域函式的契約。
- 線路層測試證明序列化與傳輸行為。
- 瀏覽器旅程證明一條介面路徑。
- 重播集證明在具代表性案例上的行為。
- 稽核日誌證明權限邊界守住了。

不要把較低層的證據，當成較高層主張的證明。

## 刻意保留未知數

規格可以寫「實作可以選擇任何在時間預算內回應的唯讀來源」。這不是含糊。這是一個刻意委派出去的決策，有邊界，也有證明。

證據改變時，規格也應該跟著演進。把鎖定與有界選擇背後的理由保留下來，讓之後的團隊不必考古就能修改它們。

## 動手實作

這個實驗室驗證每一個契約表面、檢查決策模式，並寫出 `outputs/executable-specification.json`。

```bash
python3 code/main.py
npx tsx code/main.ts
python3 -m unittest discover code/tests -v
```

把「寫入正式環境」這個決策從鎖定改成委派。解釋為什麼 schema 接受這個值，產品風險卻不接受。

## 練習

1. 把一張待辦清單上的票轉換成六個規格表面。
2. 把三條實作指示換成一個不變式加兩個範例。
3. 標記每一個決策，並替每個鎖定或有界的選擇說明理由。
4. 替每個不變式加上一張證明收據。
5. 拿掉一條既沒有證據、也沒有風險理由的限制。

## 延伸閱讀

- [Nuseibeh and Easterbrook, Requirements Engineering: A Roadmap](https://www.cs.toronto.edu/~sme/papers/2000/ICSE2000.pdf)，探討目標、精確規格、驗證、共識與演進之間的關係。
- [Zave and Jackson, Four Dark Corners of Requirements Engineering](https://doi.org/10.1145/237432.237434)，把環境假設、需求與規格分開。
- [Gotel and Finkelstein, An Analysis of the Requirements Traceability Problem](https://doi.org/10.1109/ICRE.1994.292398)，保留一項需求為何存在、從何而來。

## 帶走的成果

保留 `outputs/executable-specification.json`。它會成為程式撰寫代理與人工審查者共用的契約。
