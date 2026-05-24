# Uni API Gateway

统一 API 网关，聚合 DeepSeek、Kimi、GLM、Gemini 等多个 AI 平台，用户自己管理自己的凭证，per-user 隔离。

## 功能

- 统一 OpenAI 兼容端点 (`/v1/chat/completions`)
- 用户注册/登录，每人一个 API Key
- 凭证管理：添加/查看/删除各平台账号
- **Per-user 凭证隔离**：每个用户只能使用自己的凭证
- Gemini OAuth 流程代理
- 深色主题响应式 Web UI

## 部署

```bash
cp .env.example .env
# 编辑 .env 填入实际的后端密钥
npm install
npm start
```

## 依赖的后端服务

| 平台 | 后端项目 | 隔离方式 |
|------|---------|----------|
| DeepSeek | ds-free-api | per-key accounts 绑定 |
| Kimi | kimi2api (二开) | per-key accounts 绑定 |
| GLM | zai2api (二开) | per-key tokens 绑定 |
| Gemini | gcli2api (二开) | owner_key 列过滤 |

## 安全

- 后端密钥通过环境变量配置，不要硬编码
- 凭证绑定通过文件操作完成，无 shell 命令注入风险
- 本地 DB 不存储原始凭证，只存元数据
