import {createClient} from 'npm:@supabase/supabase-js@2.90.1'
import {identity,drive} from '../gi-video-archive/drive.mjs'
import {media} from './media.mjs'
const env=(k:string)=>Deno.env.get(k)!
async function lookup(hash:string){
 const db=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{autoRefreshToken:false,persistSession:false}})
 const {data,error}=await db.from('gi_video_outbox')
  .select('status,expires_at,confirmed_sha,gi_video_runs!inner(demo,folder,recipe,gi_video_assets(slot,drive_id,sha,bytes))')
  .eq('ticket_hash',hash).gt('expires_at',new Date().toISOString()).maybeSingle()
 return error?null:data
}
Deno.serve(request=>media(request,lookup,async()=>drive(await identity(env))))
