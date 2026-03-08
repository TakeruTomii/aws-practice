# CQRS + CDC 設計書

手動構築用の設計書。PostgreSQL を RDB とし、複数テーブルの結合結果を 1 テーブルに保持しつつ、CDC で同期し、CQRS と API Gateway + Lambda による CRUD を実現する。

---

## 1. 概要・目的

### 1.1 目的

- **結合クエリの結果保持**: `users`, `orders`, `order_items` を JOIN した結果を 1 つの読取用テーブル（`order_view`）に保存する。
- **CDC（Change Data Capture）**: 元テーブルが更新されたら、読取用テーブルに自動で反映する。
- **CQRS**: 書き込み（コマンド）と読み取り（クエリ）を分離する。
- **CRUD API**: API Gateway + Lambda で各テーブルの CRUD および読取用テーブルの参照を提供する。

### 1.2 スコープ

- **使用技術**: PostgreSQL（RDS または Aurora）、API Gateway、Lambda、Kinesis Data Streams。CDC は **DMS** または **Aurora 論理レプリケーション** の 2 方式を記載（いずれも Kinesis + Lambda で order_view を更新）。
- **対象読者**: 後から手動で AWS 上に構築する人。初めて作る前提で、各方式とも一番シンプルな構成に限定する。

### 1.3 用語

| 用語 | 説明 |
|------|------|
| **CQRS** | Command Query Responsibility Segregation。書き込み（コマンド）と読み取り（クエリ）でモデル・経路を分ける。 |
| **CDC** | Change Data Capture。ソース DB の変更を検知し、別のテーブルやシステムに反映すること。 |
| **コマンド** | データを変更する操作（INSERT/UPDATE/DELETE）。本設計では各元テーブルへの書き込み。 |
| **クエリ** | データを参照する操作（SELECT）。本設計では `order_view` への読み取りのみ。 |
| **書き込みモデル** | 正規化された元テーブル（users, orders, order_items）。 |
| **読取モデル** | 結合結果を格納したテーブル（order_view）。 |

---

## 2. アーキテクチャ

### 2.1 CQRS の分離

- **コマンド側**: API Gateway → Lambda → PostgreSQL の **users / orders / order_items** へ INSERT/UPDATE/DELETE。書き込みはここだけ。
- **クエリ側**: API Gateway → Lambda → PostgreSQL の **order_view** へ SELECT のみ。書き込み系（POST/PUT/DELETE）は提供しない。
- **CDC**: 元テーブルの変更を検知し、**order_view** を更新する。両方式とも「変更 → Kinesis → Lambda → order_view 更新」で eventual consistency を実現する。

### 2.2 方式 A: DMS → Kinesis → Lambda

```mermaid
flowchart LR
  subgraph client [Client]
    API[API]
  end
  subgraph aws [AWS]
    APIGW[API Gateway]
    LambdaCRUD[Lambda CRUD]
    LambdaCDC[Lambda CDC]
    Kinesis[Kinesis Data Streams]
    DMS[DMS]
    RDS[(PostgreSQL)]
  end
  API --> APIGW
  APIGW --> LambdaCRUD
  LambdaCRUD --> RDS
  RDS -->|"CDC"| DMS
  DMS --> Kinesis
  Kinesis --> LambdaCDC
  LambdaCDC --> RDS
```

- クライアントは API Gateway 経由で CRUD（Lambda）とクエリ（同じまたは別 Lambda）を呼ぶ。
- PostgreSQL（RDS または Aurora）の変更を DMS がキャプチャし、ターゲットを Kinesis に設定。Lambda（CDC 用）が Kinesis を消費し、order_view を更新する。

### 2.3 方式 B: Aurora 論理レプリ → Kinesis → Lambda

```mermaid
flowchart LR
  subgraph client [Client]
    API[API]
  end
  subgraph aws [AWS]
    APIGW[API Gateway]
    LambdaCRUD[Lambda CRUD]
    LambdaCDC[Lambda CDC]
    Kinesis[Kinesis Data Streams]
    Aurora[(Aurora PostgreSQL)]
  end
  API --> APIGW
  APIGW --> LambdaCRUD
  LambdaCRUD --> Aurora
  Aurora -->|"Logical Repl"| Kinesis
  Kinesis --> LambdaCDC
  LambdaCDC --> Aurora
```

- Aurora PostgreSQL の「論理レプリケーションを Kinesis に流す」機能を使用。DMS は使わない。
- 変更は Kinesis → Lambda（CDC 用）→ order_view 更新。方式 A と同様、常駐 EC2/ECS は不要。

---

## 3. データモデル

### 3.1 書き込みモデル（元テーブル）

連結の中心は **orders**（orders が users と order_items を結ぶ）。

| テーブル | カラム | 備考 |
|----------|--------|------|
| **users** | `id` (PK), `name` | ユーザ |
| **orders** | `user_id` (FK→users.id), `id` (PK), `buyer`, `shipping_address` | 注文。連結の軸。 |
| **order_items** | `order_id` (FK→orders.id), `id` (PK), `name`, `price`, `quantity` | 注文明細 |

### 3.2 読取モデル（1 テーブル）

- **テーブル名**: `order_view`
- **用途**: どのユーザにどのアイテムを届けるか一覧できるビューとして利用。
- **カラム**: `order_id`, `user_name`, `buyer`, `item_id`, `item_name`, `total_price`
  - `total_price` は `price × quantity` を想定。
- **主キー**: `(order_id, item_id)` の複合主キー（1 オーダー 1 アイテム 1 行）。

### 3.3 結合クエリの定義

order_view に格納する内容は、以下の SELECT に相当する。

```sql
SELECT
  o.id AS order_id,
  u.name AS user_name,
  o.buyer,
  oi.id AS item_id,
  oi.name AS item_name,
  (oi.price * oi.quantity) AS total_price
FROM orders o
JOIN users u ON u.id = o.user_id
JOIN order_items oi ON oi.order_id = o.id;
```

CDC 時に、元テーブルの変更に応じてこの結果を order_view へ **UPSERT**（INSERT または UPDATE）または **DELETE** する。

---

## 4. API 仕様

### 4.1 コマンド側（各元テーブルの CRUD）

ベース URL はデプロイ後の API Gateway の URL（例: `https://xxxx.execute-api.<region>.amazonaws.com/prod`）。認証は未実装でも可とし、手動構築時に決める。

#### users

| Method | Path | 説明 |
|--------|------|------|
| GET | /users | 一覧取得 |
| GET | /users/{userId} | 1 件取得 |
| POST | /users | 作成（body: `name`） |
| PUT | /users/{userId} | 更新（body: `name`） |
| DELETE | /users/{userId} | 削除 |

#### orders

| Method | Path | 説明 |
|--------|------|------|
| GET | /orders | 一覧取得 |
| GET | /orders/{orderId} | 1 件取得 |
| POST | /orders | 作成（body: `user_id`, `buyer`, `shipping_address`） |
| PUT | /orders/{orderId} | 更新（body: `user_id`, `buyer`, `shipping_address`） |
| DELETE | /orders/{orderId} | 削除 |

#### order_items

| Method | Path | 説明 |
|--------|------|------|
| GET | /orders/{orderId}/items | 指定注文の明細一覧 |
| GET | /orders/{orderId}/items/{itemId} | 1 件取得 |
| POST | /orders/{orderId}/items | 追加（body: `name`, `price`, `quantity`） |
| PUT | /orders/{orderId}/items/{itemId} | 更新（body: `name`, `price`, `quantity`） |
| DELETE | /orders/{orderId}/items/{itemId} | 削除 |

#### リクエスト・レスポンス例（POST /users）

- リクエスト: `{"name": "Alice"}`
- レスポンス: `{"id": "uuid-xxx", "name": "Alice"}`（作成された id を返す想定）

### 4.2 クエリ側（order_view の参照のみ）

| Method | Path | 説明 |
|--------|------|------|
| GET | /order-view | 一覧取得（order_view 全体） |
| GET | /order-view?order_id=xxx | 指定 order_id の行のみ（任意） |
| GET | /order-view/{orderId}/{itemId} | 1 行取得（任意） |

- **書き込み系（POST/PUT/DELETE）は提供しない**。order_view は CDC 経由でのみ更新する。

---

## 5. CDC 設計

### 5.1 両方式の共通方針

- **両方式とも Kinesis を挟み、Lambda で order_view を更新する**。常駐 EC2/ECS は使わない。
- 元テーブル（users / orders / order_items）の INSERT/UPDATE/DELETE → 変更ストリーム → Kinesis → Lambda → order_view の INSERT/UPDATE/DELETE。

### 5.2 方式 A: DMS → Kinesis → Lambda

- **流れ**: PostgreSQL（RDS または Aurora）を **ソース**、DMS の **ターゲット** を **Kinesis Data Streams 1 本**（1 シャード）にし、変更がストリームに流れる。**Lambda 1 つ** を Kinesis のコンシューマにし、その Lambda 内で order_view を更新する。
- **リソース**: DMS タスク 1 つ、Kinesis 1 ストリーム・1 シャード、Lambda 1 つ。
- **メリット**: マネージド、スロット管理不要。RDS / Aurora どちらでも可。
- **デメリット**: DMS と Kinesis の設定・コスト。

### 5.3 方式 B: Aurora 論理レプリ → Kinesis → Lambda

- **流れ**: **Aurora PostgreSQL** の「論理レプリケーションを Kinesis に流す」機能を使う。Aurora が WAL から論理ログを出し **Kinesis Data Streams 1 本**（1 シャード）に送る。**Lambda 1 つ** を Kinesis のコンシューマにし、その Lambda 内で order_view を更新する。DMS は使わない。
- **前提**: **Aurora PostgreSQL** を使用する（この機能は RDS for PostgreSQL 単体では提供されない）。
- **リソース**: Aurora クラスター 1 つ、Kinesis 1 ストリーム・1 シャード、Lambda 1 つ。
- **メリット**: DMS が不要、サーバレス。
- **デメリット**: Aurora 専用。RDS のみの環境では方式 A（DMS）を選ぶ。

### 5.4 order_view への反映ロジック（方針）

- **users の変更**: 当該 user に紐づく orders を特定し、それらに紐づく order_view の行の `user_name` を再計算して UPDATE。または該当 order_id の order_view 行を削除し、再 SELECT で INSERT。
- **orders の変更**: 当該 order_id に紐づく order_view の行を DELETE し、orders/users/order_items を JOIN した結果で該当 order_id の行を INSERT（または UPSERT）。
- **order_items の変更**: 当該 (order_id, item_id) の order_view 行を UPSERT または DELETE（削除時は DELETE）。
- **冪等性**: 同じ変更が複数回 Lambda に届いても、order_view の主キー (order_id, item_id) で UPSERT すれば結果は一致させる。DELETE は冪等に実行。

---

## 6. インフラ・AWS リソース

### 6.1 シンプル構成の原則

- 各方式ともリソース数を最小限にする。Kinesis 1 ストリーム・1 シャード、CDC 用 Lambda 1 つ。方式 A は DMS タスク 1 つ、方式 B は Aurora の論理レプリ設定のみ。常駐 EC2/ECS は使わない。

### 6.2 共通リソース

- **PostgreSQL**: RDS for PostgreSQL または Aurora PostgreSQL（方式 B の場合は Aurora 必須）。
- **VPC**: プライベートサブネット（DB 用）、Lambda 用に VPC 内に配置する場合は同じ VPC のサブネット・SG。
- **Lambda**: CRUD 用（users/orders/order_items 用 + order_view 読取用）、CDC 用 1 つ。VPC 内に置く場合は DB への接続経路を確保。
- **API Gateway**: REST API 1 つ。Lambda と統合。
- **Secrets Manager**: DB 認証情報の保存（推奨）。Lambda から参照。

### 6.3 方式 A 追加

- **DMS**: レプリケーションインスタンス 1 台、ソースエンドポイント（PostgreSQL）、ターゲットエンドポイント（Kinesis）。タスク 1 つで users, orders, order_items の変更をキャプチャし、Kinesis に送る。
- **Kinesis Data Streams**: 1 ストリーム、1 シャード。

### 6.4 方式 B 追加

- **Aurora PostgreSQL**: クラスター 1 つ。論理レプリケーションを Kinesis に流す設定（Aurora のドキュメントに従う）。
- **Kinesis Data Streams**: 1 ストリーム、1 シャード。

### 6.5 ネットワーク・セキュリティ

- Lambda を VPC 内に置く場合: 同一 VPC のプライベートサブネットに配置し、RDS/Aurora の SG で Lambda からのアクセスを許可。
- DB 認証: Secrets Manager に格納し、Lambda は IAM で Secrets Manager の参照権限を持つ。
- API Gateway: 初回は認証なしでも可。必要に応じて IAM や API Key を後から追加。

---

## 7. 構築手順の概要（手動構築用）

以下は「何をいつやるか」の地図。詳細な手順は別途コンソール・CLI の手順書を参照する。

### 7.1 共通

1. **VPC と DB の準備**: VPC、サブネット、SG を用意。RDS または Aurora を作成し、パラメータグループで必要なら `wal_level=logical`（方式 B の場合など）を設定。
2. **テーブル作成**: users, orders, order_items, order_view の DDL を実行。
3. **Secrets Manager**: DB の認証情報を登録。
4. **Lambda（CRUD・クエリ）**: users/orders/order_items の CRUD と order_view の GET を担当する Lambda を実装・デプロイ。VPC 設定と Secrets Manager 参照を設定。
5. **API Gateway**: リソースとメソッドを定義し、上記 Lambda と統合。デプロイしてベース URL を確認。
6. **動作確認**: 各テーブルへの CRUD と、order_view の GET ができることを確認。

### 7.2 方式 A: CDC 部分

7. DMS のレプリケーションインスタンスを作成（VPC 内）。
8. DMS でソースエンドポイント（PostgreSQL）とターゲットエンドポイント（Kinesis）を作成。
9. DMS タスクを作成。ソースを上記 PostgreSQL、ターゲットを Kinesis にし、users, orders, order_items をキャプチャするように設定。
10. CDC 用 Lambda を作成。Kinesis をイベントソースにし、受信した変更に応じて order_view を更新するロジックを実装。VPC と DB 接続を設定。
11. 元テーブルにデータを投入・更新し、order_view に反映されることを確認。

### 7.3 方式 B: CDC 部分

7. Aurora で論理レプリケーションを Kinesis に流す機能を有効化（Aurora のマニュアルに従う）。
8. Kinesis Data Streams を 1 本作成（1 シャード）。
9. CDC 用 Lambda を作成。Kinesis をイベントソースにし、受信した変更に応じて order_view を更新するロジックを実装。VPC と Aurora 接続を設定。
10. 元テーブルにデータを投入・更新し、order_view に反映されることを確認。

---

## 8. 制約・注意事項・今後の拡張

### 8.1 想定している制約

- 単一リージョンでの構成を想定。
- 読取側（order_view）は eventual consistency。元テーブル更新直後に order_view が即時反映されるとは限らない（数秒程度のラグを許容）。
- 方式 B は Aurora PostgreSQL 専用。RDS のみの場合は方式 A を採用する。

### 8.2 注意

- 本番運用前に、バックアップ（RDS/Aurora のスナップショット等）とモニタリング（DMS タスクや Lambda のエラー、Kinesis のイテレーター年齢等）を検討すること。
- レプリケーションスロット（方式 B の場合）や DMS タスクの停止・再開時は、order_view の遅延や再同期の扱いを確認すること。

### 8.3 今後の拡張例

- 複数の読取モデル（別用途の view テーブル）を追加し、同じ CDC ストリームから複数 Lambda で更新する。
- 別リージョンや別 DB への CDC（DMS の別ターゲットや、Kinesis のコンシューマを増やす）で、分析用にデータを複製する。
