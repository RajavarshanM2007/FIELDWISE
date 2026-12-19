/** One-line JSON logs: CloudWatch Logs Insights can filter on any field (`fields @timestamp, msg | filter level = "error"`). Never log secrets. */
type Level = 'info' | 'warn' | 'error';
export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, msg, ...fields, ts: new Date().toISOString() });
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
}

/** 'aws-lambda' when running in the Lambda runtime, otherwise the local emulation — so the UI never mislabels the source. */
export const runtimeName = (): 'aws-lambda' | 'local-emulation' => (process.env.AWS_LAMBDA_FUNCTION_NAME ? 'aws-lambda' : 'local-emulation');
