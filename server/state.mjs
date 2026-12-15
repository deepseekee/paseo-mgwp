import { randomUUID } from 'node:crypto';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function persistence(value) {
  if(value===undefined)return {version:1,data:{kind:'mgwp',id:randomUUID()}};
  if(value?.version!==1 || value.data?.kind!=='mgwp' || typeof value.data.id!=='string' || !uuid.test(value.data.id))
    throw new Error('Invalid MGWP state');
  return {version:1,data:{kind:'mgwp',id:value.data.id}};
}
