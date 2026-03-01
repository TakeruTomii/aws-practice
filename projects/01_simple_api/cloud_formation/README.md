# 01_simple_api

## Overview
RESTful API for CRUD operation for User Resource with simplest architecture in AWS

## Architecture
API Gateway + Lambda + DynamoDB

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | /users | List all users |
| GET | /users/{userId} | Get a user by ID |
| POST | /users | Create user (body: name, email) |
| PUT | /users/{userId} | Update user (body: name, email) |
| DELETE | /users/{userId} | Delete user |

Base URL: use `ApiEndpoint` from CloudFormation stack Outputs after deploy.

**Verify with curl** (replace `<api-endpoint>` with the actual base URL, e.g. `https://xxxx.execute-api.<region>.amazonaws.com/prod`):

```bash
# List all users
curl -s <api-endpoint>/users

# Get a user by ID
curl -s <api-endpoint>/users/<userId>

# Create user
curl -s -X POST <api-endpoint>/users \
  -H "Content-Type: application/json" \
  -d '{"name":"Alice","email":"alice@example.com"}'

# Update user
curl -s -X PUT <api-endpoint>/users/<userId> \
  -H "Content-Type: application/json" \
  -d '{"name":"Alice Updated","email":"alice.new@example.com"}'

# Delete user
curl -s -X DELETE <api-endpoint>/users/<userId>
```

---

## CloudFormation

### Validate CloudFormation stack

Validate template syntax before deploying.

```bash
aws cloudformation validate-template --template-body file://template.yaml --region <region> --profile <profile>
```

### Create S3 Bucket

Bucket to store the Lambda deployment ZIP. Bucket name must be globally unique.

```bash
aws s3 mb s3://<bucket-name> --region <region> --profile <profile>
```

### Create/Update Zip

Package Lambda code and dependencies. Run from `src/lambda/users`.

```bash
cd src/lambda/users
npm install
zip -r ../../../deploy.zip .
```

### Copy to S3 Bucket

Upload the ZIP to S3. Default CodeKey in the template is `lambda/users.zip`.

```bash
aws s3 cp deploy.zip s3://<bucket-name>/lambda/users.zip --region <region> --profile <profile>
```

### Create CloudFormation stack

First-time deploy. Pass CodeBucket and CodeKey as parameters. `CAPABILITY_NAMED_IAM` is required because the template creates IAM roles.

```bash
aws cloudformation create-stack \
  --stack-name user-api-stack \
  --template-body file://template.yaml \
  --parameters ParameterKey=CodeBucket,ParameterValue=<bucket-name> ParameterKey=CodeKey,ParameterValue=lambda/users.zip \
  --capabilities CAPABILITY_NAMED_IAM \
  --region <region> \
  --profile <profile>
```

Run from the `cloud_formation` directory.

### Update CloudFormation stack

Use when the template or parameters change. If nothing changed, you get "No updates are to be performed".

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

Use when only Lambda code changes (template unchanged). Upload new ZIP to S3, then point the function to it.

```bash
# After creating ZIP and copying to S3 (see above)
aws lambda update-function-code \
  --function-name UserApiHandler \
  --s3-bucket <bucket-name> \
  --s3-key lambda/users.zip \
  --region <region> \
  --profile <profile>
```

### Delete CloudFormation stack

Remove the stack and its resources. Also use when stack is in ROLLBACK_COMPLETE (cannot update; delete then create again).

```bash
aws cloudformation delete-stack --stack-name user-api-stack --region <region> --profile <profile>
# Wait for deletion to complete (optional)
aws cloudformation wait stack-delete-complete --stack-name user-api-stack --region <region> --profile <profile>
```


### Key learning points

1. **Creation order is driven by references; use DependsOn when needed**  
   Resource order is determined by `!Ref` / `!GetAtt` dependencies, not YAML order. If you need A before B but there is no reference, add `DependsOn: A` to B. For API Gateway methods that invoke Lambda, create `AWS::Lambda::Permission` first and add `DependsOn: ApiGatewayInvokePermission` to each Method.

2. **Use CAPABILITY_NAMED_IAM when creating IAM resources**  
   If the template creates IAM roles or policies, `create-stack` / `update-stack` must include `--capabilities CAPABILITY_NAMED_IAM` or the call is rejected.

3. **Check Events when a stack fails**  
   For `CREATE_FAILED` or `ROLLBACK_COMPLETE`, use the stack’s **Events** tab (or `aws cloudformation describe-stack-events`) and look at which resource failed and why (Status reason / ResourceStatusReason).

4. **ROLLBACK_COMPLETE stacks cannot be updated**  
   When a stack is in `ROLLBACK_COMPLETE`, `update-stack` is not allowed. To retry, run delete-stack, wait for completion, then create-stack again.

5. **Updating only Lambda code**  
   If only the Lambda code changes (template and parameters unchanged), `update-stack` returns "No updates are to be performed". Upload the new ZIP to S3 and run `aws lambda update-function-code` to deploy the new code.

6. **DynamoDB AttributeDefinitions: key attributes only**  
   Only attributes used as partition key, sort key, or GSI/LSI keys belong in `AttributeDefinitions`. Attributes like `name` or `email` that are not keys do not need to be listed; Lambda can save them with PutItem/UpdateItem.

7. **Upload the Lambda ZIP to S3 before create-stack**  
   When Lambda code is specified from S3, the ZIP must exist at the given bucket and key before create-stack; otherwise Lambda creation fails.

8. **Use Outputs for URLs and important values**  
   Define **Outputs** for the API URL and table name so you can read them via `describe-stacks` or the console. For the API URL, use the stage name (e.g. `prod`) as a literal string; `!Ref ApiStage` returns the stage ID, not the name.