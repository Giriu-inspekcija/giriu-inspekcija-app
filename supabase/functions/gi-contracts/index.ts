import {serve} from './handler.mjs'
Deno.serve(req=>serve(req,(key:string)=>Deno.env.get(key)))
