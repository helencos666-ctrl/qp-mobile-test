# 韩国量化大叔 · 手机版测试（PWA）
【纸面模拟，不是真实交易】线上：https://qp-mobile-test.onrender.com
- 代码：本目录 = GitHub 仓库 helencos666-ctrl/qp-mobile-test；Render 免费 Web 服务 qp-mobile-test（push 到 main 自动部署）
- 数据：`python3 scripts/make_snapshot.py` 生成快照（只读本机账本），`scripts/refresh_mobile.sh` 一键刷新并推送
- 访问：试用码（7 天，哈希在 Render 环境变量，明文只在 /workspace/quant-product/mobile-test-access.txt）
- 没有 /admin、没有下单/提现/转账代码、不读任何交易所密钥

## 数据快照自动刷新（不重新部署）
- 箱子上 `scripts/snapshot_loop.sh start|stop|status`：每 15 分钟 `make_snapshot` + 只把加密的 `snapshot.enc` 强推到本仓库 `data` 分支（永远 1 个提交）。日志 /workspace/qp-data-push.log，pidfile /workspace/qp-data-push.pid。
- 服务器运行时从 `raw.githubusercontent.com/.../data/data/snapshot.enc` 拉取（缓存 5 分钟，失败回退随包快照）。
- 停止：`bash scripts/snapshot_loop.sh stop`。
