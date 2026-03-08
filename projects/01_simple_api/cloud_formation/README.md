# 01_simple_api

## Overview

AWS で最もシンプルな構成の、User リソース向け CRUD REST API。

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

ベース URL はデプロイ後の CloudFormation スタック Outputs の `ApiEndpoint` を参照。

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

## CloudFormation

### Validate CloudFormation stack

テンプレートの文法をチェック。デプロイ前に実行すると安心。

```bash
aws cloudformation validate-template --template-body file://template.yaml --region <region> --profile <profile>
```

### Create S3 Bucket

Lambda 用 ZIP を置くバケット。バケット名はグローバルで一意にすること。

```bash
aws s3 mb s3://<bucket-name> --region <region> --profile <profile>
```

### Create/Update Zip

Lambda のコードと依存関係を ZIP 化。`src/lambda/users` で実行する。

```bash
cd src/lambda/users
npm install
zip -r ../../../deploy.zip .
```

### Copy to S3 Bucket

ZIP を S3 にアップロード。テンプレートの CodeKey デフォルトは `lambda/users.zip`。

```bash
aws s3 cp deploy.zip s3://<bucket-name>/lambda/users.zip --region <region> --profile <profile>
```

### Create CloudFormation stack

初回デプロイ。パラメータで CodeBucket / CodeKey を渡す。テンプレートで IAM ロールを作るため `CAPABILITY_NAMED_IAM` が必須。

```bash
aws cloudformation create-stack \
  --stack-name user-api-stack \
  --template-body file://template.yaml \
  --parameters ParameterKey=CodeBucket,ParameterValue=<bucket-name> ParameterKey=CodeKey,ParameterValue=lambda/users.zip \
  --capabilities CAPABILITY_NAMED_IAM \
  --region <region> \
  --profile <profile>
```

`cloud_formation` ディレクトリで実行すること。

### Update CloudFormation stack

テンプレートやパラメータを変えたときに実行。変更がなければ "No updates are to be performed" になる。

```bash
aws cloudformation update-stack \
  --stack-name user-api-stack \
  --template-body file://template.yaml \
  --parameters ParameterKey=CodeBucket,ParameterValue=<bucket-name> ParameterKey=CodeKey,ParameterValue=lambda/users.zip \
  --capabilities CAPABILITY_NAMED_IAM \
  --region <region> \
  --profile <profile>
```

### Update Lambda code

Lambda のコードだけ変えたときに使う。ZIP を S3 にアップロードしてから、このコマンドで関数のコードを差し替える。

```bash
# ZIP 作成・S3 アップロード（上記の Create/Update Zip と Copy を実行）後
aws lambda update-function-code \
  --function-name UserApiHandler \
  --s3-bucket <bucket-name> \
  --s3-key lambda/users.zip \
  --region <region> \
  --profile <profile>
```

### Delete CloudFormation stack

スタックとそのリソースを削除。ROLLBACK_COMPLETE のスタックは update できないので、削除してから create し直す場合にも使う。

```bash
aws cloudformation delete-stack --stack-name user-api-stack --region <region> --profile <profile>
# 削除完了を待つ（任意）
aws cloudformation wait stack-delete-complete --stack-name user-api-stack --region <region> --profile <profile>

# 削除成功確認
ws cloudformation describe-stacks --stack-name user-api-stack --region <region> --profile <profile>
```


### Key learning points

1. **Creation order is driven by references; use DependsOn when needed**  
   リソースの作成順は YAML の並びではなく `!Ref` / `!GetAtt` の依存関係で決まる。A を B より先に作りたいのに参照がない場合は、B に `DependsOn: A` を書く。API Gateway の Method が Lambda を呼ぶ場合は、先に `AWS::Lambda::Permission` を作り、各 Method に `DependsOn: ApiGatewayInvokePermission` を付ける。

2. **Use CAPABILITY_NAMED_IAM when creating IAM resources**  
   テンプレートで IAM ロールやポリシーを作る場合、`create-stack` / `update-stack` に `--capabilities CAPABILITY_NAMED_IAM` を付けないと拒否される。

3. **Check Events when a stack fails**  
   `CREATE_FAILED` や `ROLLBACK_COMPLETE` のときは、スタックの **Events** タブ（または `aws cloudformation describe-stack-events`） で、どのリソースがなぜ失敗したか（Status reason / ResourceStatusReason）を確認する。

4. **ROLLBACK_COMPLETE stacks cannot be updated**  
   スタックが `ROLLBACK_COMPLETE` のときは `update-stack` は使えない。やり直すなら delete-stack → 完了を待つ → create-stack の流れになる。

5. **Updating only Lambda code**  
   Lambda のコードだけ変えた（テンプレート・パラメータはそのまま）場合は `update-stack` では「No updates are to be performed」になる。ZIP を S3 にアップロードし、`aws lambda update-function-code` でコードを更新する。

6. **DynamoDB AttributeDefinitions: key attributes only**  
   `AttributeDefinitions` に書いていいのはパーティションキー・ソートキー・GSI/LSI のキーに使う属性だけ。`name` や `email` などキーにしない属性は書かなくてよく、Lambda の PutItem/UpdateItem でそのまま保存できる。

7. **Upload the Lambda ZIP to S3 before create-stack**  
   Lambda の Code を S3 で指定している場合、create-stack の前にそのバケット・キーに ZIP をアップロードしておく。ないと Lambda の作成で失敗する。

8. **Use Outputs for URLs and important values**  
   API の URL やテーブル名は **Outputs** に出しておくと、`describe-stacks` やコンソールで確認しやすい。URL はステージ名（例: `prod`）を文字列で使う。`!Ref ApiStage` は Stage の ID になるので、URL 用には `prod` のように固定する方が確実。

9. **API Gateway invokes Lambda via POST**  
   API Gateway と Lambda の間では、クライアントが GET/PUT/DELETE などで呼び出しても、**Lambda の呼び出しは常に POST** で行われる。Lambda 側では `event.httpMethod` や `event.path` で元のメソッドやパスを判別する。