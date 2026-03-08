# 01_simple_api (CDK)

## Overview

AWS で最もシンプルな構成の、User リソース向け CRUD REST API。CloudFormation 版と同じ API 仕様を CDK (TypeScript) でデプロイする。

## Architecture

API Gateway + Lambda + DynamoDB

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | /users | ユーザ一覧取得 |
| GET | /users/{userId} | ユーザ1件取得 |
| POST | /users | ユーザ作成（body: name, email） |
| PUT | /users/{userId} | ユーザ更新（body: name, email） |
| DELETE | /users/{userId} | ユーザ削除 |

ベース URL はデプロイ後の CDK スタック Outputs の `ApiEndpoint`（または `cdk deploy` の出力）を参照。

**curl で確認**（`<api-endpoint>` を実際のベース URL に置き換える。例: `https://xxxx.execute-api.<region>.amazonaws.com/prod`）:

```bash
# 一覧取得
curl -s <api-endpoint>/users

# 1件取得
curl -s <api-endpoint>/users/<userId>

# 作成
curl -s -X POST <api-endpoint>/users \
  -H "Content-Type: application/json" \
  -d '{"name":"Alice","email":"alice@example.com"}'

# 更新
curl -s -X PUT <api-endpoint>/users/<userId> \
  -H "Content-Type: application/json" \
  -d '{"name":"Alice Updated","email":"alice.new@example.com"}'

# 削除
curl -s -X DELETE <api-endpoint>/users/<userId>
```

---

## CDK

### 前提

- Node.js が入っていること
- AWS 認証（`aws configure` または `--profile` で使うプロファイル）が済んでいること
- 初回のみ: そのアカウント・リージョンで `cdk bootstrap` が完了していること（未実行なら `cdk bootstrap` を実行）

**実行ディレクトリ**: 以下のコマンドはすべて **`projects/01_simple_api/cdk`** で実行する。

### Deploy（デプロイ）

ビルドしてからデプロイ。プロファイルを使う場合は `--profile <profile>` を付ける。

```bash
cd projects/01_simple_api/cdk
npm run build
cdk deploy --profile <profile>
```

初回やセキュリティ関連の変更があると「Do you wish to deploy these changes (y/n)」と聞かれるので、デプロイするなら `y` を入力。

### Destroy（スタック削除）

デプロイしたスタックとリソースを削除する。

```bash
cd projects/01_simple_api/cdk
cdk destroy --profile <profile>
```

### その他の便利なコマンド

| コマンド | 説明 |
|----------|------|
| `npm run build` | TypeScript をビルド |
| `npx cdk diff` | デプロイ済みスタックと現在のコードの差分を表示 |
| `npx cdk synth` | 合成された CloudFormation テンプレートを出力 |
| `npx cdk bootstrap` | アカウント・リージョンに CDK 用の Bootstrap スタックを作成／更新 |

### Key learning points

1. **スタック名は `bin` で決まる**  
   `bin/cdk.ts` の `new UserApiStack(app, 'CdkStack', {})` の第2引数が CloudFormation のスタック名になる。ここでは `CdkStack`。

2. **NodejsFunction が Lambda をバンドルする**  
   Lambda のコードは `NodejsFunction` が esbuild でバンドルしてデプロイする。ZIP を S3 に事前アップロードする必要はない。エントリは `lib/user-api-stack.ts` の `entry` で指定（例: `../src/lambda/users/index.js`）。

3. **IAM は grant で付与する**  
   DynamoDB へのアクセスは `table.grantReadWriteData(handler)` のように書く。CloudFormation でポリシーを手で書く必要がない。

4. **API Gateway は LambdaIntegration で紐付け**  
   `LambdaIntegration` を使うと、API Gateway から Lambda を呼ぶ権限（`AWS::Lambda::Permission`）や DependsOn を CDK が自動で扱う。

5. **Outputs で URL を出す**  
   `new CfnOutput(this, 'ApiEndpoint', { value: api.url, ... })` で API のベース URL をスタック出力に出しておくと、デプロイ後に `cdk deploy` の出力やコンソールからコピーして curl で確認しやすい。

6. **Bootstrap のバージョン**  
   **Bootstrap** とは、CDK がデプロイを行うために、その AWS アカウント・リージョンに最初に用意する土台のこと。S3 バケット（アセット置き場）やデプロイ用 IAM ロールなどが CloudFormation の「Bootstrap スタック」として 1 回だけ作成される。アカウント・リージョンごとに `cdk bootstrap` を 1 回実行すれば、あとは `cdk deploy` を繰り返し使える。CDK をアップグレードしたあと、「Bootstrap toolkit stack version X or later is needed」と出たら、そのアカウント・リージョンで `cdk bootstrap` を再実行して Bootstrap スタックを更新する。

7. **既存リソースとの名前衝突**  
   CloudFormation などで同じ Lambda 名（例: `UserApiHandler`）や Log Group を既に作っていると、CDK のスタック作成で「already exists」になる。既存の Log Group を削除するか、別スタックを削除してからデプロイする。Log Group の削除例（プロファイル・リージョンは必要に応じて付ける）:

   ```bash
   aws logs delete-log-group --log-group-name /aws/lambda/UserApiHandler --profile <profile-name>
   ```

8. **curl では `-X` を忘れずに**  
   PUT/DELETE などは `curl -X PUT` / `curl -X DELETE` と指定する。`-X` を付けないと GET として送られ、API Gateway でルートにマッチせず "Missing Authentication Token" になることがある。
