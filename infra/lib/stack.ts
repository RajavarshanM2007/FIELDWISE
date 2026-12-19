import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CfnOutput, Duration, RemovalPolicy, Stack, Tags } from 'aws-cdk-lib';
import type { StackProps } from 'aws-cdk-lib';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { Alarm, ComparisonOperator, TreatMissingData } from 'aws-cdk-lib/aws-cloudwatch';
import { Rule, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { CorsHttpMethod, HttpApi, HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

/**
 * Every resource here has one job (see docs/DEPLOYMENT.md for cost notes on each):
 *   DynamoDB      observations + decision snapshots. Provisioned 10 RCU / 5 WCU by default: a HARD ceiling on spend and inside the
 *                 25 RCU/WCU "always free" allowance, instead of on-demand billing that scales with traffic. Switch with `-c dynamoBilling=on-demand`.
 *   Lambda ingest EventBridge-scheduled: fetch latest PM2.5 near each ground, store (only what changed), snapshot the decision
 *   Lambda api    read-only: evidence + engine output (same engine package as the browser)
 *   HTTP API      public GET endpoints, throttled, CORS limited to localhost + the Amplify origin(s) you pass with `-c amplifyOrigin=...`
 *   EventBridge   the schedule (default every 30 min; `-c ingestMinutes=60` halves it)
 *   SSM param     OpenAQ API key (SecureString, created by hand — CloudFormation cannot create SecureStrings; never in this repo)
 *   CloudWatch    ingest-failure alarm + 1-week log retention (explicit log groups, so no helper Lambda is created)
 * AWS Amplify Hosting is intentionally NOT defined here: connecting a GitHub repo needs an OAuth/GitHub-App authorisation that cannot
 * (and should not) be put in a template. It is created once in the console; see docs/DEPLOYMENT.md.
 */
export class FieldwiseStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);
    const grounds = readFileSync(join(import.meta.dirname, '..', 'grounds.json'), 'utf8');
    const keyParam = '/fieldwise/openaq-api-key';
    const ctx = (k: string) => this.node.tryGetContext(k) as string | undefined;

    const origins = (ctx('amplifyOrigin') ?? '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
    for (const o of origins) if (!/^https:\/\/[a-z0-9.-]+$/i.test(o)) throw new Error(`amplifyOrigin must look like https://main.d123abc.amplifyapp.com (got "${o}")`);
    const ingestMinutes = Number(ctx('ingestMinutes') ?? 30);
    if (!Number.isInteger(ingestMinutes) || ingestMinutes < 15 || ingestMinutes > 1440) throw new Error('ingestMinutes must be an integer between 15 and 1440');
    const onDemand = ctx('dynamoBilling') === 'on-demand';

    const table = new Table(this, 'Table', {
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      ...(onDemand ? { billingMode: BillingMode.PAY_PER_REQUEST } : { billingMode: BillingMode.PROVISIONED, readCapacity: 10, writeCapacity: 5 }),
      timeToLiveAttribute: 'ttl',
      removalPolicy: RemovalPolicy.DESTROY, // hackathon: `cdk destroy` leaves nothing behind
    });

    const logs = (name: string) => new LogGroup(this, name, { retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY });
    const apiLogs = logs('ApiLogs'), ingestLogs = logs('IngestLogs');
    const common = {
      runtime: Runtime.NODEJS_22_X,
      entry: join(import.meta.dirname, '..', '..', 'backend', 'src', 'handlers.ts'),
      memorySize: 256,
      environment: { TABLE_NAME: table.tableName, GROUNDS_JSON: grounds, OPENAQ_KEY_PARAM: keyParam },
      bundling: { minify: true, target: 'node22', externalModules: ['@aws-sdk/*'] }, // SDK v3 ships in the Lambda runtime
    };

    const apiFn = new NodejsFunction(this, 'ApiFn', { ...common, handler: 'api', timeout: Duration.seconds(15), logGroup: apiLogs });
    const ingestFn = new NodejsFunction(this, 'IngestFn', { ...common, handler: 'ingestHandler', timeout: Duration.minutes(2), logGroup: ingestLogs });

    // least privilege: the API can only READ the table; ingest can read/write it and read exactly one SSM parameter
    table.grantReadData(apiFn);
    table.grantReadWriteData(ingestFn);
    ingestFn.addToRolePolicy(new PolicyStatement({
      actions: ['ssm:GetParameter'],
      resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter${keyParam}`],
    }));

    const rule = new Rule(this, 'IngestSchedule', {
      schedule: Schedule.rate(Duration.minutes(ingestMinutes)),
      targets: [new LambdaFunction(ingestFn, { retryAttempts: 1 })],
    });

    const httpApi = new HttpApi(this, 'HttpApi', {
      corsPreflight: {
        allowOrigins: ['http://localhost:5173', 'http://localhost:4173', ...origins],
        allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.OPTIONS], maxAge: Duration.hours(1),
      },
    });
    const integ = new HttpLambdaIntegration('ApiIntegration', apiFn);
    httpApi.addRoutes({ path: '/health', methods: [HttpMethod.GET], integration: integ });
    httpApi.addRoutes({ path: '/grounds', methods: [HttpMethod.GET], integration: integ });
    httpApi.addRoutes({ path: '/grounds/{id}/{kind}', methods: [HttpMethod.GET], integration: integ });
    const stage = httpApi.defaultStage?.node.defaultChild as import('aws-cdk-lib/aws-apigatewayv2').CfnStage | undefined;
    if (stage) stage.defaultRouteSettings = { throttlingBurstLimit: 20, throttlingRateLimit: 10 }; // caps request volume (and so spend) from any client

    new Alarm(this, 'IngestErrors', {
      metric: ingestFn.metricErrors({ period: Duration.hours(1) }),
      threshold: 1, evaluationPeriods: 1, comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING, alarmDescription: 'Ingest Lambda failed — live data will go stale (and the engine will abstain).',
    });

    Tags.of(this).add('project', 'fieldwise'); // lets Cost Explorer / the Billing console filter this project's spend

    new CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint, description: 'Set as VITE_API_URL in Amplify (and for local web builds)' });
    new CfnOutput(this, 'TableName', { value: table.tableName });
    new CfnOutput(this, 'IngestFunctionName', { value: ingestFn.functionName, description: 'Invoke once manually to seed data' });
    new CfnOutput(this, 'IngestLogGroup', { value: ingestLogs.logGroupName, description: 'aws logs tail <this> --follow' });
    new CfnOutput(this, 'ApiLogGroup', { value: apiLogs.logGroupName });
    new CfnOutput(this, 'IngestRuleName', { value: rule.ruleName, description: 'aws events disable-rule --name <this> pauses ingestion' });
    new CfnOutput(this, 'OpenAQKeyParameter', { value: keyParam, description: 'Create this SecureString yourself before the first ingest' });
  }
}
