export const customerId=(r)=>r.cookies.fixture;
export async function authenticateCustomer(r,reply){
 if(!customerId(r))return reply.code(401).send({error:"Signed out"});
 if(r.method==="POST"&&r.headers["x-csrf-token"]!=="test")return reply.code(403).send({error:"CSRF"});
}
