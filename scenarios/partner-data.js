import {batch,local,sale,touch,traffic} from './data.js';

export const D1 = '2026-12-04';
export const D2 = '2026-12-05';
export const SEAL1 = '2026-12-06';
export const SEAL2 = '2026-12-07';

function pineMarketingDay1() {
  return [
    touch('pc1-d',local(D1,'08:00:00'),'delivered','pc1'),
    touch('pc1-o',local(D1,'08:01:00'),'opened','pc1'),
    touch('pc1-c',local(D1,'08:02:00'),'claimed','pc1'),
    touch('pc1-r',local(D1,'10:00:00'),'redeemed','pc1',{sale:'ps1'}),
    touch('pc2-d',local(D1,'08:10:00'),'delivered','pc2'),
    touch('pc2-o',local(D1,'08:11:00'),'opened','pc2'),
    touch('pc2-c',local(D1,'08:12:00'),'claimed','pc2'),
    touch('pc3-d',local(D1,'08:20:00'),'delivered','pc3'),
    touch('pc4-d',local(D1,'08:30:00'),'delivered','pc4'),
    touch('pc5-d',local(D1,'08:40:00'),'delivered','pc5'),
    touch('pc6-d',local(D1,'08:50:00'),'delivered','pc6'),
  ];
}

function pineMarketingDay2() {
  return [
    touch('pd1-d',local(D2,'09:00:00'),'delivered','pd1'),
    touch('pd1-o',local(D2,'09:01:00'),'opened','pd1'),
    touch('pd1-c',local(D2,'09:02:00'),'claimed','pd1'),
    touch('pd1-r',local(D2,'11:00:00'),'redeemed','pd1',{sale:'ps3'}),
    touch('pd2-d',local(D2,'09:10:00'),'delivered','pd2'),
    touch('pd3-d',local(D2,'09:20:00'),'delivered','pd3'),
    touch('pd4-d',local(D2,'09:30:00'),'delivered','pd4'),
    touch('pd5-d',local(D2,'09:40:00'),'delivered','pd5'),
    touch('pd6-d',local(D2,'09:50:00'),'delivered','pd6'),
  ];
}

function willowMarketingDay1() {
  return [
    touch('wc1-d',local(D1,'08:00:00'),'delivered','wc1'),
    touch('wc1-o',local(D1,'08:01:00'),'opened','wc1'),
    touch('wc1-c',local(D1,'08:02:00'),'claimed','wc1'),
    touch('wc1-r',local(D1,'10:05:00'),'redeemed','wc1',{sale:'ws1'}),
    touch('wc2-d',local(D1,'08:10:00'),'delivered','wc2'),
  ];
}

export function lateWillow() {
  return batch('w-m1-late','willow','marketing',D1,[
    touch('wc3-d',local(D1,'11:00:00'),'delivered','wc3'),
    touch('wc4-d',local(D1,'11:10:00'),'delivered','wc4'),
    touch('wc5-d',local(D1,'11:20:00'),'delivered','wc5'),
    touch('wc6-d',local(D1,'11:30:00'),'delivered','wc6'),
  ]);
}

export function cityBatches() {
  return [
    batch('p-t1','pine','traffic',D1,[traffic('pt1',local(D1),100,30)]),
    batch('p-s1','pine','pos',D1,[sale('ps1',local(D1,'09:04:00'),3600),
      sale('ps2',local(D1,'14:00:00'),2900,{sku:'oil',channel:'cash'})]),
    batch('p-m1','pine','marketing',D1,pineMarketingDay1()),
    batch('p-t2','pine','traffic',D2,[traffic('pt2',local(D2),120,36)]),
    batch('p-s2','pine','pos',D2,[sale('ps3',local(D2,'09:30:00'),2000)]),
    batch('p-m2','pine','marketing',D2,pineMarketingDay2()),
    batch('p-s3','pine','pos',SEAL1),
    batch('p-m3','pine','marketing',SEAL1),
    batch('p-s4','pine','pos',SEAL2),
    batch('p-m4','pine','marketing',SEAL2),
    batch('w-t1','willow','traffic',D1,[traffic('wt1',local(D1),40,10)]),
    batch('w-s1','willow','pos',D1,[sale('ws1',local(D1,'09:26:00'),800),
      sale('ws9',local(D1,'15:00:00'),500)]),
    batch('w-m1','willow','marketing',D1,willowMarketingDay1()),
    batch('w-t2','willow','traffic',D2,[traffic('wt2',local(D2),50,12)]),
    batch('w-s2','willow','pos',D2),
    batch('w-m2','willow','marketing',D2,[
      touch('wd1-d',local(D2,'09:00:00'),'delivered','wd1'),
      touch('wd2-d',local(D2,'09:10:00'),'delivered','wd2'),
    ]),
    batch('w-s3','willow','pos',SEAL1),
    batch('w-m3','willow','marketing',SEAL1),
    batch('w-s4','willow','pos',SEAL2),
    batch('w-m4','willow','marketing',SEAL2),
  ];
}

export function ridgeBatches() {
  return [
    batch('r-t1','ridge','traffic',D1),
    batch('r-s1','ridge','pos',D1),
    batch('r-m1','ridge','marketing',D1),
    batch('r-s2','ridge','pos',D2),
    batch('r-m2','ridge','marketing',D2),
    batch('r-s3','ridge','pos',SEAL1),
    batch('r-m3','ridge','marketing',SEAL1),
  ];
}
