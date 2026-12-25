const fs=require('fs'),solc=require('solc'),ganache=require('ganache'),{ethers}=require('ethers');
const src={};for(const d of ['src','test/mocks'])for(const f of fs.readdirSync(d))src[d+'/'+f]={content:fs.readFileSync(d+'/'+f,'utf8')};
const out=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources:src,settings:{evmVersion:'shanghai',optimizer:{enabled:true,runs:200},outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}}),
 {import:p=>({contents:fs.readFileSync('node_modules/'+p,'utf8')})}));
if(out.errors){out.errors.forEach(e=>console.log(e.formattedMessage));if(out.errors.some(e=>e.severity==='error'))process.exit(1)}
const art=(f,n)=>out.contracts[(f.startsWith('Mock')?'test/mocks/':'src/')+f+'.sol'][n];
let pass=0,fail=0;const ok=(c,m)=>{c?pass++:fail++;if(!c)console.log('FAIL',m)};
const near=(a,b)=>a>b-20n&&a<b+20n;
(async()=>{
 const g=ganache.provider({logging:{quiet:true},chain:{hardfork:'shanghai'},wallet:{totalAccounts:12}});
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

 // autopay
 {const[v,s]=await mk(1);await reverts(()=>v.connect(other).setAutopay(true),'only member turns it on');ok(!await v.autopay(),'off by default');
  await reverts(()=>v.connect(other).autoPay(),'refused while off');await tx(v.setAutopay(true));
  await reverts(()=>v.connect(other).autoPay(),'no down payment yet');await tx(v.deposit(u(2000)));
  await reverts(()=>v.connect(other).autoPay(),'not due yet');await warp(D);
  const b=await bal(s.address),inst=await v.installment();await tx(v.connect(other).autoPay());
  ok(b-await bal(s.address)===inst,'takes one installment');await reverts(()=>v.connect(other).autoPay(),'only once per due date');
  await warp(2*D);await tx(v.connect(other).autoPay());await tx(v.connect(other).autoPay());await reverts(()=>v.connect(other).autoPay(),'caught up');
  await warp(D);await tx(usdc.connect(s).approve(v.target,0n));await reverts(()=>v.connect(other).autoPay(),'no allowance');
  await tx(usdc.connect(s).approve(v.target,u(30000)));await tx(v.setAutopay(false));await reverts(()=>v.connect(other).autoPay(),'turned off');
  await tx(v.setAutopay(true));await tx(fac.setPaused(true));await reverts(()=>v.connect(other).autoPay(),'deposits paused');await tx(fac.setPaused(false));
  await warp(6*D);await reverts(()=>v.connect(other).autoPay(),'lapsed vault is not charged');
  await tx(v.withdraw());await reverts(()=>v.connect(other).autoPay(),'closed')}
 // hardship pause
 {const[v]=await mk(2);await reverts(()=>v.pauseSchedule(),'nothing to pause yet');await tx(v.deposit(u(2000)));
  await reverts(()=>v.connect(other).pauseSchedule(),'only member');
  const d=await v.nextDue();await tx(v.pauseSchedule());ok(await v.nextDue()===d+BigInt(3*D),'due date moves 3 periods');
  await reverts(()=>v.pauseSchedule(),'only once');await tx(v.setAutopay(true));await warp(3*D);
  await reverts(()=>v.connect(other).autoPay(),'no autopay during pause');ok(!await v.isLapsed(),'not lapsed');
  await warp(D);await tx(v.connect(other).autoPay());ok(await v.nextDue()===d+BigInt(4*D),'schedule continues shifted')}
 {const[v]=await mk(3);await tx(v.deposit(u(2000)));await warp(4*D);ok(!await v.isLapsed(),'late but not lapsed');
  await tx(v.pauseSchedule());await warp(3*D);ok(!await v.isLapsed(),'pause rescues a late vault')}
 {const[v]=await mk(4);await tx(v.deposit(u(2000)));await warp(6*D);ok(await v.isLapsed(),'lapsed');await reverts(()=>v.pauseSchedule(),'too late after lapse')}
 // no-lending vaults get both features
 {const[v]=await mk(5,false);await tx(v.deposit(u(2000)));await tx(v.setAutopay(true));await warp(D);await tx(v.connect(other).autoPay());
  await tx(v.pauseSchedule());ok(await v.pauseUsed(),'no-lending pause')}

 // Aave connector
 {const[v,s]=await mk(6);await tx(v.deposit(u(10000)));
  const total=await mgr.totalAssets(),want=total*40n/100n-await ad.totalAssets();await tx(mgr.allocate(0,want));
  ok(await ad.totalAssets()===total*40n/100n&&await bal(aTok.target)===total*40n/100n,'supplied to the market');
  ok(await ad.available()===await ad.totalAssets(),'all available');
  const before=await v.value();await tx(usdc.mint(aTok.target,u(100)));await tx(aave.accrue(ad.target,u(100)));ok(await v.value()>before,'interest raises value');
  await tx(mgr.deallocate(0,u(50)));await tx(mgr.allocate(0,u(10)));ok(await mgr.totalAssets()>=total+u(99),'moves both ways');
  await tx(aave.setPaused(true));ok(await ad.available()===0n,'paused: nothing available');ok(await mgr.readable(0),'paused is still readable');
  const out=await bal(aTok.target);await tx(aave.setPaused(false));await tx(aave.borrowOut(out-u(5)));ok(await ad.available()===u(5),'only the cash in the market');
  await reverts(()=>mgr.deallocate(0,u(100)),'cannot take lent-out cash');
  await tx(usdc.mint(aTok.target,out-u(5)));await tx(v.withdraw());ok(await v.closed(),'withdrawal pulls from the market when cash is back')}
 // the clock: blocked time never counts against the member
 const M=D, stay=async(v,d,m)=>ok(await v.nextDue()-d>=BigInt(m)&&await v.nextDue()-d<BigInt(m+60),'due date moved by the stoppage');
 {const[a]=await mk(7),[b]=await mk(8,false);await tx(a.deposit(u(2000)));await tx(b.deposit(u(2000)));
  const da=await a.nextDue(),db=await b.nextDue();await warp(M+2*D);
  await tx(fac.setPaused(true));ok(await a.blocked()&&await b.blocked(),'both stopped');await warp(10*M);
  ok(!await a.isLapsed()&&!await b.isLapsed(),'no lapse while paused');await reverts(()=>a.closeLapsed(),'cannot close');await reverts(()=>b.closeLapsed(),'cannot close no-lending');
  await tx(fac.setPaused(false));await stay(a,da,10*M);await stay(b,db,10*M);
  // lending pause stops earning vaults only; overlapping pauses count once
  await tx(mgr.setPaused(true));ok(await a.blocked()&&!await b.blocked(),'only earning stopped');await warp(M);
  await tx(fac.setPaused(true));await warp(M);await tx(mgr.setPaused(false));ok(await a.blocked(),'factory pause still on');await warp(M);await tx(fac.setPaused(false));
  await stay(a,da,13*M);await stay(b,db,12*M);
  await tx(a.deposit(await a.installment()));await tx(b.deposit(await b.installment()));ok(true,'can pay again');
  await warp(8*M);ok(await a.isLapsed()&&await b.isLapsed(),'still lapses when payments are open');await tx(a.closeLapsed());await tx(b.closeLapsed());ok(await a.closed(),'closed')}
 // a vault already lapsed stays lapsed through a pause
 {const[v]=await mk(9);await tx(v.deposit(u(2000)));await warp(6*M);await tx(mgr.setPaused(true));ok(await v.isLapsed(),'pause does not revive');await tx(mgr.setPaused(false));await tx(v.closeLapsed())}
 // unreadable platform, then write-off
 {const[v,s]=await mk(10);await tx(v.deposit(u(10000)));
  const have=await ad.totalAssets();if(have>0n)await tx(mgr.deallocate(0,have));
  await tx(mgr.allocate(1,(await mgr.totalAssets())*30n/100n));
  await tx(a2.setBroken(true));ok(!await v.blocked(),'not recorded yet');await tx(mgr.connect(other).sync());ok(await v.blocked(),'anyone can record it');
  await tx(a2.setBroken(false));await tx(mgr.sync());ok(!await v.blocked(),'clears');
  await tx(a2.setBroken(true));await tx(mgr.sync());await tx(mgr.announceWriteOff(1,'gone','link'));await warp(7*D+10);await tx(mgr.writeOff(1));
  const d=await v.nextDue();await warp(20*M);ok(await v.blocked()&&!await v.isLapsed()&&await v.nextDue()>d,'stopped for good');
  const fees=await v.poolFees(),b=await bal(s.address),val=await v.value();await tx(v.withdraw());
  const got=await bal(s.address)-b;ok(got>=val+fees-u(1),'no exit fee and pool fees returned');ok(await pp.reserved()>=0n,'reserve ok')}
 console.log('features:',pass,'passed,',fail,'failed');process.exit(fail?1:0);
})();
