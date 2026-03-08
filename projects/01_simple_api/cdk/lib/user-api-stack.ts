import {CfnOutput, RemovalPolicy, Stack, StackProps} from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import {Table, AttributeType, BillingMode} from 'aws-cdk-lib/aws-dynamodb';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as path from 'path';
import { LambdaIntegration, RestApi } from 'aws-cdk-lib/aws-apigateway';

export class UserApiStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // DynamoDB Table
    const table = new Table(this, 'UsersTable', {
      tableName: 'Users',
      partitionKey: {
        name: 'userId',
        type: AttributeType.STRING,
      },
      billingMode: BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
    })

    // Lambda Function
    const handler = new NodejsFunction(this, 'UserApiHandler', {
      functionName: 'UserApiHandler',
      entry: path.join(__dirname, '../src/lambda/users/index.js'),
      environment: {
        TABLE_NAME: table.tableName,
      }
    })
    table.grantReadWriteData(handler)

    // API Gateway
    const api = new RestApi(this, 'UsersRestApi', {
      restApiName: 'UserCRUDApi',
      description: 'REST API for User CRUD',
    })
    const lambdaIntegration = new LambdaIntegration(handler, {
      proxy: true,
    })
    
    const usersResource = api.root.addResource('users')
    usersResource.addMethod('GET', lambdaIntegration)
    usersResource.addMethod('POST', lambdaIntegration)

    const userIdResource = usersResource.addResource('{userId}')
    userIdResource.addMethod('GET', lambdaIntegration)
    userIdResource.addMethod('PUT', lambdaIntegration)
    userIdResource.addMethod('DELETE', lambdaIntegration)

    // Outputs
    new CfnOutput(this, 'ApiEndpoint', {
      description: 'Base URL of the User API',
      value: api.url,
      exportName: `${this.stackName}-ApiEndpoint`
    })
    new CfnOutput(this, 'UsersTableName', {
      description: 'Name of Users DynamoDB Table',
      value: table.tableName,
    })
  }
}
