// Flexible terms (6 to 60 months) and down payments (10% to 50%).
const fs=require('fs'),solc=require('solc'),ganache=require('ganache'),{ethers}=require('ethers');
const src={};for(const d of ['src','test/mocks'])for(const f of fs.readdirSync(d))src[d+'/'+f]={content:fs.readFileSync(d+'/'+f,'utf8')};
const out=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources:src,settings:{evmVersion:'shanghai',optimizer:{enabled:true,runs:200},outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}}),
 {import:p=>({contents:fs.readFileSync('node_modules/'+p,'utf8')})}));
if(out.errors){out.errors.forEach(e=>console.log(e.formattedMessage));if(out.errors.some(e=>e.severity==='error'))process.exit(1)}
const art=(f,n)=>out.contracts[(f.startsWith('Mock')?'test/mocks/':'src/')+f+'.sol'][n];
let pass=0,fail=0;const ok=(c,m)=>{c?pass++:fail++;if(!c)console.log('FAIL',m)};
const near=(a,b)=>a>b-20n&&a<b+20n;
(async()=>{
 const g=ganache.provider({logging:{quiet:true},chain:{hardfork:'shanghai'},wallet:{totalAccounts:40}});
 const p=new ethers.BrowserProvider(g,undefined,{cacheTimeout:-1});const S=async i=>p.getSigner(i);
 const admin=await S(0),D=30*86400,u=n=>BigInt(n)*1000000n;
 const dep=async(f,n,...a)=>{const x=art(f,n);const c=await new ethers.ContractFactory(x.abi,x.evm.bytecode.object,admin).deploy(...a);await c.waitForDeployment();return c};
 const tx=async t=>(await t).wait();
 const reverts=async(fn,m)=>{try{await tx(fn());ok(false,m)}catch{ok(true)}};
 const warp=async s=>{await g.request({method:'evm_increaseTime',params:[s]});await g.request({method:'evm_mine',params:[]})};
 const usdc=await dep('MockUSDC','MockUSDC'),bal=a=>usdc.balanceOf(a);
 const a1=await dep('MockAdapter','MockAdapter',usdc.target),a2=await dep('MockAdapter','MockAdapter',usdc.target);
 const mgr=await dep('LendingManager','LendingManager',usdc.target,admin.address,[a1.target,a2.target]);
 await tx(a1.setManager(mgr.target));await tx(a2.setManager(mgr.target));
 const tr=await dep('Treasury','Treasury',usdc.target,admin.address,Array(4).fill(10000000n));
 const pp=await dep('PublicPool','PublicPool',usdc.target,tr.target);
 const fac=await dep('LifeBondFactory','LifeBondFactory',mgr.target,admin.address,pp.target,D,D,3*D);
 await tx(pp.setFactory(fac.target));await tx(mgr.setFactory(fac.target));
 let next=1;
 const open=async(months,goal,pct,lends)=>{const s=await S(next++);await tx(fac.connect(s).createVault(months,u(goal),lends,pct*100));
  const v=new ethers.Contract(await fac.vaultOf(s.address),art('LifeBondVault','LifeBondVault').abi,s);
  await tx(usdc.mint(s.address,u(30000)));await tx(usdc.connect(s).approve(v.target,u(30000)));return[v,s]};
 // limits
 for(const[m,d,why] of [[5,2000,'5 months'],[61,2000,'61 months'],[12,900,'9% down'],[12,5100,'51% down'],[12,1050,'10.5% down'],[12,0,'no down']])
  await reverts(()=>fac.createVault(m,u(10000),true,d),'refuses '+why);
 // the corners and some in-between choices all reach the goal on time and pay out in full
 for(const[m,goal,pct,lends] of [[6,1000,10,false],[6,1000,50,true],[60,20000,10,true],[60,20000,50,false],[12,1000,20,false],[24,10000,30,true],[7,1234,13,false],[36,10000,50,false]]){
  const tag=[m,goal,pct,lends].join('/');const[v,s]=await open(m,goal,pct,lends);
  const down=u(goal)*BigInt(pct)/100n;ok(await v.DOWN()===down,'down '+tag);
  await reverts(()=>v.deposit(down-1n),'small down '+tag);await tx(v.deposit(down));
  ok(await v.scheduleTotal()===down+BigInt(m)*(await v.installment()),'schedule '+tag);
  let n=0;while(!await v.matured()&&n<70){await tx(v.deposit(await v.installment()));await warp(D);n++}
  ok(n===m&&near(await v.balance(),u(goal)),'goal '+tag+' in '+n);
  const b=await v.balance(),f=await v.poolFees(),h=await bal(s.address);await tx(v.withdraw());ok(near(await bal(s.address)-h,b+f),'payout and holdback '+tag);
  console.log(tag,'monthly',ethers.formatUnits(await v.installment(),6))}
 // a short vault: partial withdrawal only while 6 payments are left
 {const[v]=await open(6,1000,20,false);await tx(v.deposit(u(200)));await tx(v.withdrawPart(u(40)));ok(await v.partUsed(),'6-month: allowed before the first payment')}
 {const[v]=await open(6,1000,20,false);await tx(v.deposit(u(200)));await tx(v.deposit(await v.installment()));await reverts(()=>v.withdrawPart(u(40)),'6-month: refused after one payment')}
 // lapse and early exit at the smallest down payment
 {const[v,s]=await open(6,1000,10,false);await tx(v.deposit(u(100)));const h=await bal(s.address);await tx(v.withdraw());ok(await bal(s.address)-h===u(99)*97n/100n,'3% exit');
  const[w]=await open(6,1000,10,false);await tx(w.deposit(u(100)));await warp(5*D+60);await tx(w.closeLapsed());ok(await w.value()===u(99)*95n/100n,'5% lapse')}
 console.log('flex:',pass,'passed,',fail,'failed');process.exit(fail?1:0);
})();
