#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { UserApiStack } from '../lib/user-api-stack';

const app = new cdk.App();
new UserApiStack(app, 'CdkStack', {});
