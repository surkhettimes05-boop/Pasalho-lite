import pg from "pg";
import {randomUUID as id} from "node:crypto";
const target=new URL(process.env.DATABASE_URL);
if(process.env.APP_ENV!=="staging" || process.env.PASALHO_DEMO!=="sandbox-only" ||
   target.hostname!=="127.0.0.1" || target.port!=="55435" || target.pathname!=="/pasalho_sandbox") throw Error("Wrong demo destination");
const db=new pg.Client({connectionString:target.toString()});
await db.connect();
const store=id(),owner=id(),cashiers=[id(),id()];
const groups=[
 ["Rice","Mansuli","Basmati","Jeera Masino","Sona Mansuli","Jumli Marshi",["1 kg","2 kg","5 kg","10 kg","20 kg"],[150,290,710,1390,2700]],
 ["Pulses","Masoor Dal","Moong Dal","Chana Dal","Black Lentils","Rajma"],
 ["Grains","Atta","Maida","Chiura","Barley","Buckwheat"],
 ["Oil","Mustard Oil","Sunflower Oil","Soybean Oil","Sesame Oil","Rice Bran Oil",["200 ml","500 ml","1 L","2 L","5 L"],[60,145,280,550,1300]],
 ["Spices","Turmeric","Cumin","Chilli","Coriander","Garam Masala"],
 ["Snacks","Aloo Chips","Dalmoth","Peanuts","Bhujia","Corn Puffs"],
 ["Biscuits","Digestive","Butter Cookies","Glucose","Cream Biscuits","Cashew Cookies"],
 ["Noodles","Veg Noodles","Chicken Noodles","Spicy Noodles","Thukpa","Chowmein"],
 ["Tea","Ilam Tea","Green Tea","Masala Tea","Black Tea","Ginger Tea"],
 ["Dry fruits","Almonds","Cashews","Raisins","Walnuts","Dates"],
 ["Dairy","Milk Powder","Paneer","Butter","Cheese","Ghee"],
 ["Breakfast","Oats","Muesli","Corn Flakes","Granola","Choco Flakes"],
 ["Sweets","Toffee","Chocolate","Fruit Candy","Jelly","Mint"],
 ["Pantry","Sugar","Salt","Brown Sugar","Jaggery","Baking Soda"],
 ["Pickles","Mango Pickle","Lemon Pickle","Radish Pickle","Mixed Pickle","Chilli Pickle"],
 ["Drinks","Apple Juice","Mango Juice","Orange Juice","Lemon Soda","Water",["200 ml","330 ml","500 ml","1 L","2 L"],[30,45,65,120,220]],
 ["Cleaning","Laundry Powder","Dish Powder","Fabric Soap","Dish Bar","Cleaning Powder"],
 ["Personal care","Bath Soap","Face Wash","Toothpaste","Shaving Cream","Body Scrub"],
 ["Sauces","Tomato Sauce","Chilli Sauce","Soy Sauce","Momo Sauce","Garlic Sauce"],
 ["Baking","Cocoa","Cake Mix","Vanilla Mix","Custard Mix","Baking Powder"]
];
try{
 await db.query("BEGIN");
 if((await db.query('SELECT 1 FROM "User" LIMIT 1')).rowCount)throw Error("New cluster required");
 await db.query(`INSERT INTO "Location"(id,code,name,type,"updatedAt") VALUES($1,'STORE_MAIN','Surkhet Demo','STORE',now())`,[store]);
 for(const [i,uid] of [owner,...cashiers].entries()){
 const hash=i?process.env.DEMO_CASHIER_HASH:process.env.DEMO_OWNER_HASH;
 if(!/^\$2[aby]\$12\$.{53}$/.test(hash)) throw Error("Missing demo credential hash");
 await db.query('INSERT INTO "User"(id,name,email,"passwordHash",role,"updatedAt") VALUES($1,$2,$3,$4,$5,now())',[uid,i?"Demo Cashier "+i:"Demo Owner",(i?"cashier"+i:"owner")+"@pasalho.test",hash,i?"CASHIER_STORE":"OWNER_ADMIN"]);
 }
 const products=[];
 for(const [index,[category,...group]] of groups.entries()){
 const supplier=id(),receipt=id();
 await db.query('INSERT INTO "Supplier"(id,name,"updatedAt") VALUES($1,$2,now())',[supplier,"Sample "+category+" Traders"]);
 await db.query(`INSERT INTO "PurchaseReceipt"(id,"receiptNumber","supplierId","supplierReference",status,"receivedAt","postedAt","postedByUserId","idempotencyKey","dueOn")
 VALUES($1,$2,$3,$4,'POSTED',now()-interval '32 days',now()-interval '32 days',$5,$1,CURRENT_DATE+10)`,[receipt,"DEMO-GRN-"+(index+1),supplier,"SAMPLE-"+(index+1),owner]);
 for(let i=0;i<25;i++){
 const n=products.length+1;
 const packs=group[5]??["50 g","100 g","200 g","500 g","1 kg"];
 const prices=group[6]??[25,45,85,185,350];
 const price=prices[i%5]+Math.floor(i/5)*5;
 products.push({pid:id(),sku:"D"+String(n).padStart(4,"0"),barcode:String(2900000000000+n),category,
 name:group[Math.floor(i/5)]+" "+packs[i%5],price,cost:Math.round(price*0.8),receipt});
 }
 }
 await db.query(`CREATE TEMP TABLE products AS SELECT * FROM jsonb_to_recordset($1) AS t(pid text,sku text,barcode text,category text,name text,price int,cost int,receipt text)`,[JSON.stringify(products)]);
 await db.query(`INSERT INTO "Product"(id,sku,barcode,name,category,brand,unit,"costPrice","sellingPrice",mrp,"storeMinStock","updatedAt")
 SELECT pid,sku,barcode,name,category,'Sample '||category,'pcs',cost,price,price,5,now() FROM products`);
 await db.query(`INSERT INTO "PurchaseReceiptItem"(id,"purchaseReceiptId","productId",quantity,"unitCost","lineTotal")
 SELECT gen_random_uuid(),receipt,pid,50,cost,cost*50 FROM products`);
 await db.query(`INSERT INTO "InventoryMovement"(id,"productId","locationId",type,"quantityDelta","referenceType","referenceId","idempotencyKey","actorUserId","createdAt","unitCostSnapshot")
 SELECT gen_random_uuid(),pid,$1,'PURCHASE_RECEIPT',50,'PURCHASE_RECEIPT',receipt,'in-'||pid,$2,now()-interval '32 days',cost FROM products`,[store,owner]);
 await db.query(`INSERT INTO "Customer"(id,name,"phoneDisplay","phoneNormalized","updatedAt")
 SELECT gen_random_uuid(),'Test customer '||i,'9800000'||lpad(i::text,3,'0'),'9800000'||lpad(i::text,3,'0'),now() FROM generate_series(1,100) i`);
 await db.query(`INSERT INTO "LoyaltyAccount"(id,"customerId","updatedAt") SELECT gen_random_uuid(),id,now() FROM "Customer"`);
 await db.query(`CREATE TEMP TABLE sales AS SELECT p.*,gen_random_uuid()::text sid,n,
 (now()-interval '1 day'-n*interval '40 minutes')::timestamp stamp,CASE WHEN n%2=0 THEN $1::text ELSE $2::text END cashier
 FROM generate_series(1,1000) n JOIN products p ON p.sku='D'||lpad((((n-1)%500)+1)::text,4,'0')`,cashiers);
 await db.query(`INSERT INTO "Sale"(id,"receiptNumber","storeLocationId",subtotal,total,"finalizedAt","finalizedByUserId","idempotencyKey","loyaltyExpected","createdAt","updatedAt")
 SELECT sid,'DEMO-'||n,$1,price,price,stamp,cashier,sid,false,stamp,stamp FROM sales`,[store]);
 await db.query(`INSERT INTO "SaleItem"(id,"saleId","productId","skuSnapshot","productNameSnapshot",quantity,"unitPrice","regularUnitPrice","appliedUnitPrice","lineTotal","unitCostSnapshot","unitSnapshot")
 SELECT gen_random_uuid(),sid,pid,sku,name,1,price,price,price,price,cost,'pcs' FROM sales`);
 await db.query(`INSERT INTO "Payment"(id,"sourceType","sourceId",method,status,amount,"collectedAt","idempotencyKey","recordedByUserId","createdAt","updatedAt")
 SELECT gen_random_uuid(),'SALE',sid,'CASH','PAID',price,stamp,sid,cashier,stamp,stamp FROM sales`);
 await db.query(`INSERT INTO "InventoryMovement"(id,"productId","locationId",type,"quantityDelta","referenceType","referenceId","idempotencyKey","actorUserId","createdAt","unitCostSnapshot")
 SELECT gen_random_uuid(),pid,$1,'POS_SALE',-1,'SALE',sid,'sold-'||sid,cashier,stamp,cost FROM sales`,[store]);
 await db.query(`INSERT INTO "StockBalance"(id,"productId","locationId","onHand","averageUnitCost","updatedAt")
 SELECT gen_random_uuid(),pid,$1,48,cost,now() FROM products`,[store]);
 await db.query(`INSERT INTO "BookEntry"(key,day,debit,credit,amount,memo,actor) SELECT key,day,debit,credit,amount,memo,$1 FROM finance_events`,[owner]);
 const counts=(await db.query(`SELECT (SELECT count(*) FROM "Product") products,(SELECT count(*) FROM "Sale") sales,(SELECT count(*) FROM "Supplier") suppliers,(SELECT count(*) FROM "Customer") customers,(SELECT count(*) FROM "PaymentAllocation") allocations`)).rows[0];
 if(Object.values(counts).join()!=="500,1000,20,100,1000")throw Error("Unexpected sample counts");
 await db.query("COMMIT");
 console.log("Sandbox ready",counts);
} finally{await db.end()}
