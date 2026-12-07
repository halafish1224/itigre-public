# ITIGRE Public 發布守則

此倉庫是已產生靜態站與閱讀計數 Worker；原稿、CMS、Astro 建置與史料位於 `halafish1224/itigre-astro`。每次變更先讀最新 main、相關 PR、Actions log 與原稿 SHA，保留既有網站 URL、canonical、OG、內容及 Cloudflare 設定。

## 雙倉庫發布

1. 一週一個合批窗口：Astro 完成原稿、素材、SEO 與站點建置後，記錄其來源 SHA，再將已驗證內容集中送到本倉部署 PR。避免逐篇產生重複建置與 Pages 部署。
2. 合併前檢查公開站快照與來源 SHA、靜態預檢、文章對照；合併後驗正式站 HTTP 200、canonical、OG、圖片 MIME 及關鍵內頁。僅有 Actions success 不等於正式站驗收完成。
3. GitHub Pages 發布失敗先讀部署 job 日誌與最新成功 run；禁止沒有診斷就重跑失敗 CI。已經恢復或同一 SHA 有成功部署時記錄原因即可。標準公開倉 runner 雖免計費，仍須節省執行時間、產物儲存與其他服務額度。
4. 新自製封面／正文圖先於本機建立一張對應 WebP，長邊約 1200 px、不放大、品質約 82、目標每張 <=250 KB；超過註明原因，硬上限 1 MB。上傳前後驗格式、尺寸、HTTP 200 與權利來源；Cloudinary 既有資產重用、不重複轉換或上傳。
5. D1 閱讀數 Worker 為獨立部署資源。修改前檢查現有 D1 binding 與排程，跑既有測試；發布後驗 /v1/health 與 /v1/top，限流查詢，不搬移原資料或執行 migration，除非變更本身要求且另有核准。
6. GSC 404 只在 sitemap 中有唯一目標時提出轉址，5xx 留作來源故障排查；檢查 _redirects 與 canonical 不互相循環。所有轉址先在來源倉維護腳本出具報表，再審核並批次發布。

史料待查、東京旅後稿及未完成媒體的草稿應留在 Astro Draft／追蹤檔，不透過本倉公開。每次發布記錄兩倉 SHA、run、正式站驗證與回退點。
