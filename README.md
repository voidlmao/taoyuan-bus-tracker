# 桃園搭車

繁體中文的 GitHub Pages 靜態網站，可查桃園市區公車及公路／國道客運、收藏路線、更新車輛 GPS 位置及預估到站時間，以及查詢市區道路路況。最愛存在目前瀏覽器的 localStorage。路線頁會請求定位授權，並在瀏覽器內比較目前位置和所選路線及方向的車輛 GPS。點選路線即查詢車輛位置，並在路線頁每 30 秒更新車輛位置。切至路況或背景分頁時暫停定位及更新，返回後繼續。暫停定位追蹤時，路線的車輛位置仍定時更新。TDX 回應禁止或超過請求額度時，網站會暫停定時查詢，可稍後手動更新。

## 本機預覽

在專案目錄執行 `python -m http.server 8000`，再開啟 http://localhost:8000 。Pages 的發佈來源是 `main` 分支的根目錄。

## 資料來源

- [交通部 TDX](https://tdx.transportdata.tw/api-service/swagger) 提供公車與客運路線、站牌、車輛位置及到站預估。預設為瀏覽器訪客模式，受每個來源 IP 每日 20 次的限制。開啟網站即自動載入路線目錄。成功取得的路線會在同一瀏覽器保留，24 小時後再自動更新。若更新失敗，會優先顯示上次儲存的路線。第一次開啟也能搜尋隨站提供的市區備用目錄。客運目錄依桃園起訖地名篩選，涵蓋部分跨縣市路線。兩端皆在市外而中途停靠桃園的路線，請另查[公路局客運動態](https://www.taiwanbus.tw/)。
- [交通部 TDX 路況資訊 v2](https://tdx.transportdata.tw/api-service/swagger/basic/7f07d940-91a4-495d-9465-1c9df89d709c) 提供桃園市路段名稱、車速、壅塞等級及回報時間。未取到路名的資料以路段編號顯示。
- 資料無法載入或訪客額度用完時，介面提供官方查詢入口。TDX 車輛圖示只使用近五分鐘的定位回報。桃園市公車服務未提供車機時間，圖示標示網站取得資料的時間。
- 市區備用目錄記錄 2026-11-28 查閱的 [YUCTS Transit 桃園市公車目錄](https://transit.yucts.com/tw/bus?area=Taoyuan) 所載路線編號、首末站和業者，實際營運以[桃園市公車動態系統](https://tao.ibus.lhy.com.tw/ibusWeb/v0/)為準。備用目錄本身不包含即時資料。
- 路線圖使用資料來源提供的路線線型，缺少線型時以站牌間的示意虛線呈現。附近站牌在瀏覽器內使用定位排序，並用站牌代碼查詢即時到站。底圖使用 [OpenFreeMap](https://openfreemap.org/) 的無標籤向量圖層。向量底圖無法載入時，會切換至 Esri 的公開淺灰圖層。
- [Leaflet](https://leafletjs.com/) 與 [OpenStreetMap](https://www.openstreetmap.org/copyright) 提供地圖。

## 接入自己的 TDX API

若要擴充訪客額度，可部署 `worker.mjs` 至 Cloudflare Workers，將 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET` 設為 Worker secrets，將 `PAGES_ORIGIN` 設成 Pages 的網域來源（例如 `https://voidlmao.github.io`），然後將部署網址填入 `data.js` 的 `worker`。Worker 代為呼叫定義好的 TDX 公車及路況端點。請將 TDX 金鑰保留在 Worker 的 secrets 中。

## 桃園下一班整合

「附近站牌」可以定位、調整範圍、搜尋站名、查看下一班。市區公車與 9069 等桃園市公車服務涵蓋的客運，優先使用該服務提供的站序、到站預估、車輛位置及路線線型。TDX 補充客運目錄、提供替代路線資料及道路路況。定位查附近站牌時，座標會送到桃園市公車服務，網站不儲存位置。
