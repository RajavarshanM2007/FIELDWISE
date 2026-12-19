import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import type { StackProps } from 'aws-cdk-lib';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { Alarm, ComparisonOperator, TreatMissingData } from 'aws-cdk-lib/aws-cloudwatch';
import { Rule, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { CorsHttpMethod, HttpApi, HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

/**
 * Every resource here has one job:
 *   DynamoDB      observations + audit snapshots (on-demand, TTL => cost ~ 0 at hackathon scale)
 *   Lambda ingest EventBridge-scheduled: fetch latest PM2.5 near each ground, store, snapshot decision
 *   Lambda api    read-only: evidence + engine output (same engine package as the browser)
 *   HTTP API      public GET endpoints, throttled, CORS-enabled
 *   EventBridge   the schedule
 *   SSM param     OpenAQ API key (SecureString, created by hand — CloudFormation cannot create SecureStrings)
 *   CloudWatch    ingest-failure alarm + 1-week log retention
 */
export class FieldwiseStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);
    const grounds = readFileSync(join(import.meta.dirname, '..', 'grounds.json'), 'utf8');
    const keyParam = '/fieldwise/openaq-api-key';

    const table = new Table(this, 'Table', {
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      removalPolicy: RemovalPolicy.DESTROY, // hackathon: `cdk destroy` leaves nothing behind
    });

    const common = {
      runtime: Runtime.NODEJS_22_X,
      entry: join(import.meta.dirname, '..', '..', 'backend', 'src', 'handlers.ts'),
      memorySize: 512,
      logRetention: RetentionDays.ONE_WEEK,
      environment: { TABLE_NAME: table.tableName, GROUNDS_JSON: grounds, OPENAQ_KEY_PARAM: keyParam },
      bundling: { minify: true, target: 'node22', externalModules: ['@aws-sdk/*'] }, // SDK v3 ships in the Lambda runtime
    };

    const apiFn = new NodejsFunction(this, 'ApiFn', { ...common, handler: 'api', timeout: Duration.seconds(15) });
    const ingestFn = new NodejsFunction(this, 'IngestFn', { ...common, handler: 'ingestHandler', timeout: Duration.minutes(2) });

    table.grantReadData(apiFn);
    table.grantReadWriteData(ingestFn);
    ingestFn.addToRolePolicy(new PolicyStatement({
      actions: ['ssm:GetParameter'],
      resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter${keyParam}`],
    }));

    new Rule(this, 'IngestSchedule', {
      schedule: Schedule.rate(Duration.minutes(30)),
      targets: [new LambdaFunction(ingestFn, { retryAttempts: 1 })],
    });

    const httpApi = new HttpApi(this, 'HttpApi', {
      corsPreflight: { allowOrigins: ['*'], allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.OPTIONS], maxAge: Duration.hours(1) },
    });
    const integ = new HttpLambdaIntegration('ApiIntegration', apiFn);
    httpApi.addRoutes({ path: '/health', methods: [HttpMethod.GET], integration: integ });
    httpApi.addRoutes({ path: '/grounds', methods: [HttpMethod.GET], integration: integ });
    httpApi.addRoutes({ path: '/grounds/{id}/{kind}', methods: [HttpMethod.GET], integration: integ });
    const stage = httpApi.defaultStage?.node.defaultChild as import('aws-cdk-lib/aws-apigatewayv2').CfnStage | undefined;
    if (stage) stage.defaultRouteSettings = { throttlingBurstLimit: 40, throttlingRateLimit: 20 }; // protects the account from a runaway client

    new Alarm(this, 'IngestErrors', {
      metric: ingestFn.metricErrors({ period: Duration.hours(1) }),
      threshold: 1, evaluationPeriods: 1, comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING, alarmDescription: 'Ingest Lambda failed — live data will go stale (and the engine will abstain).',
    });

    new CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint, description: 'Set as VITE_API_URL for the web build' });
    new CfnOutput(this, 'TableName', { value: table.tableName });
    new CfnOutput(this, 'IngestFunctionName', { value: ingestFn.functionName, description: 'Invoke once manually to seed data' });
  }
}
