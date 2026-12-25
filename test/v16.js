const fs=require('fs'),solc=require('solc'),ganache=require('ganache'),{ethers}=require('ethers');
const src={};for(const d of ['src','test/mocks'])for(const f of fs.readdirSync(d))src[d+'/'+f]={content:fs.readFileSync(d+'/'+f,'utf8')};
const out=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources:src,settings:{evmVersion:'shanghai',optimizer:{enabled:true,runs:200},outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}}),
 {import:p=>({contents:fs.readFileSync('node_modules/'+p,'utf8')})}));
if(out.errors){out.errors.forEach(e=>console.log(e.formattedMessage));if(out.errors.some(e=>e.severity==='error'))process.exit(1)}
const art=(f,n)=>out.contracts[(f.startsWith('Mock')?'test/mocks/':'src/')+f+'.sol'][n];
let pass=0,fail=0;const ok=(c,m)=>{c?pass++:fail++;if(!c)console.log('FAIL',m)};
const near=(a,b)=>a>b-20n&&a<b+20n;
(async()=>{
 const g=ganache.provider({logging:{quiet:true},chain:{hardfork:'shanghai'},wallet:{totalAccounts:30}});
 const p=new ethers.BrowserProvider(g,undefined,{cacheTimeout:-1});const S=async i=>p.getSigner(i);
 const admin=await S(0),D=30*86400,u=n=>BigInt(n)*1000000n;
 const dep=async(f,n,...a)=>{const x=art(f,n);const c=await new ethers.ContractFactory(x.abi,x.evm.bytecode.object,admin).deploy(...a);await c.waitForDeployment();return c};
 const tx=async t=>(await t).wait();
 const reverts=async(fn,m)=>{try{await tx(fn());ok(false,m)}catch{ok(true)}};
 const warp=async s=>{await g.request({method:'evm_increaseTime',params:[s]});await g.request({method:'evm_mine',params:[]})};
 const usdc=await dep('MockUSDC','MockUSDC'),bal=a=>usdc.balanceOf(a);
 const aave=await dep('MockAavePool','MockAavePool',usdc.target);
 const aTok=new ethers.Contract(await aave.aToken(),art('MockAavePool','MockAToken').abi,admin);
 await reverts(()=>({wait:()=>dep('AaveAdapter','AaveAdapter',aTok.target,aave.target,aTok.target)}).wait(),'wrong token');
 const ad=await dep('AaveAdapter','AaveAdapter',usdc.target,aave.target,aTok.target);
 const a2=await dep('MockAdapter','MockAdapter',usdc.target);
 const mgr=await dep('LendingManager','LendingManager',usdc.target,admin.address,[ad.target,a2.target]);
 await tx(ad.setManager(mgr.target));await tx(a2.setManager(mgr.target));
 await reverts(()=>ad.setManager(admin.address),'manager set once');
 await reverts(()=>ad.redeem(1n),'manager only');await reverts(()=>ad.supply(1n),'manager only supply');
 const tr=await dep('Treasury','Treasury',usdc.target,admin.address,Array(4).fill(10000000n));
 const pp=await dep('PublicPool','PublicPool',usdc.target,tr.target);
 const fac=await dep('LifeBondFactory','LifeBondFactory',mgr.target,admin.address,pp.target,D,D,3*D);
 await reverts(()=>fac.setPaused(true),'pause needs the link');
 await tx(pp.setFactory(fac.target));await reverts(()=>mgr.connect(admin).setFactoryPaused(true),'factory only');
 await tx(mgr.setFactory(fac.target));await reverts(()=>mgr.setFactory(admin.address),'linked once');
 const mk=async(i,lends=true)=>{const s=await S(i);await tx(fac.connect(s).createVault(36,u(10000),lends,2000));
  const v=new ethers.Contract(await fac.vaultOf(s.address),art('LifeBondVault','LifeBondVault').abi,s);
  await tx(usdc.mint(s.address,u(30000)));await tx(usdc.connect(s).approve(v.target,u(30000)));return[v,s]};
 const other=await S(11);

 const M=D;
 const open=async(i,goal,lends=true)=>{const s=await S(i);await tx(fac.connect(s).createVault(36,u(goal),lends,2000));
  const v=new ethers.Contract(await fac.vaultOf(s.address),art('LifeBondVault','LifeBondVault').abi,s);
  await tx(usdc.mint(s.address,u(30000)));await tx(usdc.connect(s).approve(v.target,u(30000)));return[v,s]};
 const finish=async v=>{let n=0;while(!await v.matured()&&n<60){await tx(v.deposit(await v.installment()));n++}return n};
 // small goal
 {const[v,s]=await open(1,1000);ok(await v.DOWN()===u(200),'$200 down');await tx(v.deposit(u(200)));const n=await finish(v);ok(n===36,'reaches $1,000 in '+n);await tx(v.withdraw());ok(await v.closed(),'closed')}
 // partial withdrawal, both vault types
 for(const[i,lends]of[[2,true],[3,false]]){const[v,s]=await open(i,10000,lends);await reverts(()=>v.withdrawPart(u(1)),'not before down');
  await tx(v.deposit(u(2000)));for(let k=0;k<6;k++)await tx(v.deposit(await v.installment()));
  if(lends){await tx(usdc.mint(a2.target,0n))}
  const inst0=await v.installment(),total0=await v.scheduleTotal(),bal0=await v.balance(),h=await bal(s.address),due=await v.nextDue(),fees=await v.poolFees(),a=bal0/4n;
  await reverts(()=>v.withdrawPart(a+u(1)),'over 25%');await reverts(()=>v.connect(other).withdrawPart(u(1)),'owner only');
  await tx(v.withdrawPart(a));ok(near(await bal(s.address)-h,a-a*3n/100n),'receives amount less 3%');ok(near(await v.balance(),bal0-a),'balance falls by the amount');
  ok(await v.nextDue()===due&&await v.poolFees()===fees,'next date and holdback unchanged');const inst1=await v.installment(),gross=(a*10000n+9799n)/9800n;ok(inst1===inst0+(gross+29n)/30n,'spread over the 30 left');ok(await v.scheduleTotal()-total0>=gross,'covers it');await reverts(()=>v.withdrawPart(u(1)),'once');
  const n=await finish(v);ok(await v.matured()&&n<=30,'reaches the goal within the term '+(6+n));
  const b=await v.balance(),h2=await bal(s.address),f=await v.poolFees();await tx(v.withdraw());ok(near(await bal(s.address)-h2,b+f),'full payout and holdback')}
 // partial withdrawal with yield: member never loses more than asked
 {const[v,s]=await open(4,10000);await tx(v.deposit(u(10000)*0n+u(5000)));await tx(mgr.allocate(0,(await mgr.totalAssets())*40n/100n));
  await tx(usdc.mint(aTok.target,u(200)));await tx(aave.accrue(ad.target,u(200)));const b=await v.balance();await tx(v.withdrawPart(u(1000)));ok(near(await v.balance(),b-u(1000)),'yield split kept');
  ok(await v.principal()<=await v.value(),'principal within value');await tx(v.withdraw())}
 // part-paid and paid-ahead members keep their credit; a loss cannot trap anyone
 {const[v]=await open(12,10000,false);await tx(v.deposit(u(2000)));const i0=await v.installment();await tx(v.deposit(i0*5n/2n));const d=await v.nextDue();
  await tx(v.withdrawPart(u(500)));ok(await v.nextDue()===d&&await v.baseCount()===2n,'credit kept');let n=0;while(!await v.matured()&&n<50){await tx(v.deposit(await v.installment()));n++}ok(await v.matured()&&n<=34,'finishes on time '+n)}
 // at least 6 payments must be left: 6 is allowed, 5 is refused
 {const[v]=await open(13,10000,false);await tx(v.deposit(u(2000)));await tx(v.deposit(await v.installment()*30n));
  await tx(v.withdrawPart((await v.balance())/4n));ok(await v.partUsed(),'allowed with 6 left')}
 {const[v]=await open(14,10000,false);await tx(v.deposit(u(2000)));await tx(v.deposit(await v.installment()*31n));const i0=await v.installment();
  await reverts(()=>v.withdrawPart(u(100)),'refused with 5 left');ok(!await v.partUsed()&&await v.installment()===i0,'nothing changed')}
 // the worked example in STATES.md
 {const[v,s]=await open(15,10000,false);await tx(v.deposit(u(2000)));ok(await v.installment()===227324264n,'example payment');for(let k=0;k<6;k++)await tx(v.deposit(await v.installment()));
  ok(await v.balance()===3316666674n,'example balance');const h=await bal(s.address);await tx(v.withdrawPart(u(800)));
  ok(await bal(s.address)-h===u(776),'example payout');ok(await v.installment()===254535149n,'example new payment')}
 // backup wallet
 {const[v,s]=await open(5,5000);const k=await S(6),x=v.connect(k);await tx(v.deposit(u(1000)));
  await reverts(()=>x.requestTakeover(),'no backup set');await reverts(()=>v.connect(other).setBackup(other.address),'owner only');await reverts(()=>v.setBackup(s.address),'not yourself');
  await tx(v.setBackup(k.address));await reverts(()=>x.requestTakeover(),'owner active');await warp(11*M);await reverts(()=>x.requestTakeover(),'too soon');await warp(M+600);
  await reverts(()=>v.connect(other).requestTakeover(),'backup only');await tx(x.requestTakeover());await reverts(()=>x.takeover(),'must wait');
  await tx(v.checkIn());ok(await v.takeoverAt()===0n,'check-in cancels');await warp(2*M);await reverts(()=>x.takeover(),'cancelled');
  await warp(10*M+600);await tx(x.requestTakeover());await warp(M+5);
  ok(await v.isLapsed(),'quiet vault has lapsed');await tx(v.connect(other).closeLapsed());ok(await v.takeoverAt()>0n,'closing does not cancel');
  await tx(x.takeover());ok(await v.owner()===k.address&&!await v.autopay(),'taken over');
  await reverts(()=>v.withdraw(),'old owner out');const h=await bal(k.address),old=await bal(s.address),cash=await v.value();await tx(x.withdraw());
  ok(await bal(k.address)-h===cash&&await bal(s.address)===old,'backup receives the money, no second fee')}
 // a backup on a finished vault gets the holdback
 {const[v,s]=await open(7,1000);const k=await S(8);await tx(v.deposit(u(1000)*0n+u(200)));await finish(v);await tx(v.setBackup(k.address));await warp(12*M+600);
  await tx(v.connect(k).requestTakeover());await warp(M+5);await tx(v.connect(k).takeover());const h=await bal(k.address),b=await v.balance(),f=await v.poolFees();
  await tx(v.connect(k).withdraw());ok(near(await bal(k.address)-h,b+f),'heir gets balance and holdback')}
 // closed vaults can never take holdbacks twice after a write-off
 {const[a]=await open(9,10000),[b]=await open(10,10000),[c]=await open(11,10000);for(const v of[a,b,c])await tx(v.deposit(u(2000)));
  await tx(a.withdraw());await warp(6*M);await tx(b.closeLapsed());
  const h=await ad.totalAssets();if(h>0n)await tx(mgr.deallocate(0,h));await tx(mgr.allocate(1,(await mgr.totalAssets())*30n/100n));
  await tx(a2.setBroken(true));await tx(mgr.announceWriteOff(1,'gone','link'));await warp(7*D+10);await tx(mgr.writeOff(1));
  const reserved=await pp.reserved();await tx(usdc.mint(a.target,10n));await tx(a.withdraw());await tx(b.withdraw());
  ok(await pp.reserved()===reserved,'reserve untouched by closed vaults');await reverts(()=>c.withdrawPart(u(100)),'use full withdraw after write-off')}
 console.log('v16:',pass,'passed,',fail,'failed');process.exit(fail?1:0);
})();
