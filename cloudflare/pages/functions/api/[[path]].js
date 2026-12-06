import {handleApi,json} from "../../../api.mjs";
export async function onRequest({request,env}) {
  try {return await handleApi(request,env);}
  catch (error) {console.error("API failure",error);return json({error:"Service unavailable"},503);}
}
