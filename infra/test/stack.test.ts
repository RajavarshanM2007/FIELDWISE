import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { parse } from 'yaml';
import { FieldwiseStack } from '../lib/stack';

/** Synthesizes the stack in-process (no AWS account, no network, no resources created) and asserts the deployment contract. */
const synth = (context: Record<string, string> = {}) => {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [], ...context } }); // skip esbuild bundling: we test the template, not the bundle
  return Template.fromStack(new FieldwiseStack(app, 'T'));
};
const root = join(import.meta.dirname, '..', '..');

describe('resource inventory (what a deploy would create)', () => {
  const t = synth();
  it('contains exactly the intended services and nothing chargeable that was not asked for', () => {
    t.resourceCountIs('AWS::DynamoDB::Table', 1);
    t.resourceCountIs('AWS::Lambda::Function', 2);        // api + ingest only: no log-retention helper Lambda
    t.resourceCountIs('AWS::Events::Rule', 1);
    t.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    t.resourceCountIs('AWS::CloudWatch::Alarm', 1);
    t.resourceCountIs('AWS::Logs::LogGroup', 2);
    for (const type of ['AWS::EC2::NatGateway', 'AWS::EC2::Instance', 'AWS::RDS::DBInstance', 'AWS::WAFv2::WebACL', 'AWS::SecretsManager::Secret', 'AWS::KMS::Key', 'AWS::SNS::Topic', 'AWS::CloudFront::Distribution', 'AWS::S3::Bucket', 'Custom::LogRetention'])
      t.resourceCountIs(type, 0);
  });
  it('tags everything with project=fieldwise for cost filtering', () => {
    t.hasResourceProperties('AWS::DynamoDB::Table', { Tags: Match.arrayWith([{ Key: 'project', Value: 'fieldwise' }]) });
  });
});

describe('DynamoDB', () => {
  it('keeps the documented key schema + TTL, and is PROVISIONED (hard cost ceiling) by default', () => {
    synth().hasResourceProperties('AWS::DynamoDB::Table', {
      KeySchema: [{ AttributeName: 'PK', KeyType: 'HASH' }, { AttributeName: 'SK', KeyType: 'RANGE' }],
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
      BillingMode: Match.absent(), ProvisionedThroughput: { ReadCapacityUnits: 10, WriteCapacityUnits: 5 },
    });
  });
  it('on-demand is available only by explicit choice', () => {
    synth({ dynamoBilling: 'on-demand' }).hasResourceProperties('AWS::DynamoDB::Table', { BillingMode: 'PAY_PER_REQUEST' });
  });
  it('is destroyed with the stack (nothing lingers after cdk destroy)', () => {
    synth().hasResource('AWS::DynamoDB::Table', { DeletionPolicy: 'Delete' });
  });
});

describe('EventBridge -> Lambda ingestion', () => {
  const t = synth();
  it('schedules the ingest Lambda every 30 minutes by default, with one retry', () => {
    t.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(30 minutes)', State: 'ENABLED', Targets: [Match.objectLike({ RetryPolicy: { MaximumRetryAttempts: 1 } })] });
    t.hasResourceProperties('AWS::Lambda::Permission', { Action: 'lambda:InvokeFunction', Principal: 'events.amazonaws.com' });
  });
  it('the target is the ingest function (handler ingestHandler), not the API function', () => {
    const fns = t.findResources('AWS::Lambda::Function');
    const ingestId = Object.keys(fns).find((k) => fns[k].Properties.Handler.endsWith('.ingestHandler'));
    const apiId = Object.keys(fns).find((k) => fns[k].Properties.Handler.endsWith('.api'));
    expect(ingestId && apiId).toBeTruthy();
    const rule = Object.values(t.findResources('AWS::Events::Rule'))[0] as any;
    expect(JSON.stringify(rule.Properties.Targets[0].Arn)).toContain(ingestId!);
    expect(JSON.stringify(rule.Properties.Targets[0].Arn)).not.toContain(apiId!);
  });
  it('the interval is configurable and validated', () => {
    synth({ ingestMinutes: '60' }).hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(1 hour)' }); // CDK normalises 60 minutes
    synth({ ingestMinutes: '90' }).hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(90 minutes)' });
    expect(() => synth({ ingestMinutes: '1' })).toThrow(/ingestMinutes/);
    expect(() => synth({ ingestMinutes: 'abc' })).toThrow(/ingestMinutes/);
  });
  it('failed ingestion raises the CloudWatch alarm (no data is not an alarm)', () => {
    t.hasResourceProperties('AWS::CloudWatch::Alarm', { MetricName: 'Errors', Namespace: 'AWS/Lambda', Threshold: 1, TreatMissingData: 'notBreaching' });
  });
});

describe('Lambda', () => {
  const t = synth();
  it('uses a current runtime, small memory, bounded time, and one-week log retention', () => {
    t.allResourcesProperties('AWS::Lambda::Function', { Runtime: 'nodejs22.x', MemorySize: 256 });
    t.allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 7 });
    for (const f of Object.values(t.findResources('AWS::Lambda::Function')) as any[]) expect(f.Properties.Timeout).toBeLessThanOrEqual(120);
  });
  it('carries no secret in its environment — only the parameter NAME', () => {
    for (const f of Object.values(t.findResources('AWS::Lambda::Function')) as any[]) {
      const env = f.Properties.Environment.Variables;
      expect(env.OPENAQ_KEY_PARAM).toBe('/fieldwise/openaq-api-key');
      expect(Object.keys(env).sort()).toEqual(['GROUNDS_JSON', 'OPENAQ_KEY_PARAM', 'TABLE_NAME']);
      expect(JSON.stringify(env)).not.toMatch(/OPENAQ_API_KEY|X-API-Key/i);
    }
  });
  it('ships both grounds from infra/grounds.json, still flagged as unverified placeholders', () => {
    const f = Object.values(t.findResources('AWS::Lambda::Function'))[0] as any;
    const g = JSON.parse(f.Properties.Environment.Variables.GROUNDS_JSON);
    expect(g.map((x: any) => x.id)).toEqual(['VLR', 'CHN']);
    expect(g.every((x: any) => x.coordsVerified === false)).toBe(true);
  });
});

describe('IAM least privilege', () => {
  const t = synth();
  const statements = () => Object.entries(t.findResources('AWS::IAM::Policy')).map(([id, p]: [string, any]) => ({ id, role: JSON.stringify(p.Properties.Roles), st: [p.Properties.PolicyDocument.Statement].flat() as any[] }));
  it('the API role can only read DynamoDB; the ingest role can read/write it', () => {
    const byRole = statements();
    const api = byRole.find((p) => p.role.includes('ApiFn'))!, ing = byRole.find((p) => p.role.includes('IngestFn'))!;
    const actions = (p: typeof api) => p.st.flatMap((s) => [s.Action].flat() as string[]);
    expect(actions(api).filter((a) => /^dynamodb:/.test(a)).every((a) => /Get|Query|Scan|BatchGet|Describe|ConditionCheck/.test(a))).toBe(true);
    expect(actions(api).some((a) => /Put|Update|Delete|BatchWrite/.test(a))).toBe(false);
    expect(actions(ing)).toEqual(expect.arrayContaining(['dynamodb:BatchWriteItem', 'dynamodb:PutItem']));
  });
  it('only the ingest role may read exactly one SSM parameter; no statement grants "*"', () => {
    const byRole = statements();
    const ssm = byRole.flatMap((p) => p.st.filter((s) => [s.Action].flat().some((a: string) => a.startsWith('ssm:'))).map((s) => ({ role: p.role, s })));
    expect(ssm).toHaveLength(1);
    expect(ssm[0].role).toContain('IngestFn');
    expect([ssm[0].s.Action].flat()).toEqual(['ssm:GetParameter']);
    expect(JSON.stringify(ssm[0].s.Resource)).toContain('parameter/fieldwise/openaq-api-key');
    for (const p of byRole) for (const s of p.st) { expect([s.Action].flat()).not.toContain('*'); expect(s.Resource).not.toBe('*'); }
  });
});

describe('HTTP API', () => {
  it('exposes only GET routes (no public write endpoint)', () => {
    const routes = Object.values(synth().findResources('AWS::ApiGatewayV2::Route')).map((r: any) => r.Properties.RouteKey as string).sort();
    expect(routes).toEqual(['GET /grounds', 'GET /grounds/{id}/{kind}', 'GET /health']);
  });
  it('is throttled (10 rps, burst 20)', () => {
    synth().hasResourceProperties('AWS::ApiGatewayV2::Stage', { DefaultRouteSettings: { ThrottlingRateLimit: 10, ThrottlingBurstLimit: 20 } });
  });
  it('CORS is localhost-only until the Amplify origin is supplied, never "*"', () => {
    const cors = (t: Template) => (Object.values(t.findResources('AWS::ApiGatewayV2::Api'))[0] as any).Properties.CorsConfiguration;
    expect(cors(synth()).AllowOrigins).toEqual(['http://localhost:5173', 'http://localhost:4173']);
    const withAmp = cors(synth({ amplifyOrigin: 'https://main.d1abc23xyz.amplifyapp.com/' }));
    expect(withAmp.AllowOrigins).toContain('https://main.d1abc23xyz.amplifyapp.com');
    expect(withAmp.AllowOrigins).not.toContain('*'); expect(withAmp.AllowMethods).toEqual(['GET', 'OPTIONS']);
  });
  it('rejects a malformed or non-https origin', () => {
    expect(() => synth({ amplifyOrigin: 'http://example.com' })).toThrow(/amplifyOrigin/);
    expect(() => synth({ amplifyOrigin: '*' })).toThrow(/amplifyOrigin/);
  });
  it('outputs what the manual steps need', () => {
    const o = synth().toJSON().Outputs;
    expect(Object.keys(o)).toEqual(expect.arrayContaining(['ApiUrl', 'TableName', 'IngestFunctionName', 'IngestLogGroup', 'ApiLogGroup', 'IngestRuleName', 'OpenAQKeyParameter']));
  });
});

describe('Amplify Hosting build spec (amplify.yml)', () => {
  const spec = parse(readFileSync(join(root, 'amplify.yml'), 'utf8'));
  const web = JSON.parse(readFileSync(join(root, 'web', 'package.json'), 'utf8'));
  it('installs and builds the web workspace, and publishes the Vite output directory', () => {
    const cmds = [...spec.frontend.phases.preBuild.commands, ...spec.frontend.phases.build.commands].join('\n');
    expect(cmds).toMatch(/npm ci .*--workspace=web/); expect(cmds).toMatch(/--workspace=engine/);
    expect(spec.frontend.phases.build.commands).toContain('npm run build -w web');
    expect(web.scripts.build).toMatch(/vite build/);
    expect(spec.frontend.artifacts.baseDirectory).toBe('web/dist');
    expect(spec.frontend.artifacts.files).toEqual(['**/*']);
  });
  it('contains no secret and no hard-coded API URL (VITE_API_URL is an Amplify environment variable)', () => {
    const text = readFileSync(join(root, 'amplify.yml'), 'utf8');
    expect(text).not.toMatch(/OPENAQ_API_KEY|AKIA|execute-api|X-API-Key/i);
  });
  it('sets security headers', () => {
    const keys = spec.frontend.customHeaders[0].headers.map((h: any) => h.key);
    expect(keys).toEqual(expect.arrayContaining(['Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options']));
  });
  it('the frontend reads the API URL from VITE_API_URL only', () => {
    const data = readFileSync(join(root, 'web', 'src', 'lib', 'data.ts'), 'utf8');
    expect(data).toMatch(/import\.meta\.env\.VITE_API_URL/);
    expect(data).not.toMatch(/execute-api/);
  });
});
