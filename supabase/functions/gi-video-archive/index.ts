import {createClient} from 'npm:@supabase/supabase-js@2.90.1'
import {serve} from './handler.mjs'
Deno.serve(request=>serve(request,(name:string)=>Deno.env.get(name),createClient))
