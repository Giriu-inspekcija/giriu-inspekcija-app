import {handler} from './handler.mjs';
Deno.serve(handler({env:(name:string)=>Deno.env.get(name)}));
