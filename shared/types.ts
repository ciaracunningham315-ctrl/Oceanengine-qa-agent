export type UserRole = 'general_ops' | 'ocean_ad_ops' | 'qianchuan_ops' | 'local_ads_ops' | 'finance_admin';

export type { ChatResult, Citation as Evidence, TraceEvent } from '../harness-server/src/types';

export interface ActiveUpdate {
  scenario_id: string;
  version_tag: string;
}
