  export function bookDims(
    pages: number,
    aspect: number,
    calRel?: number,
    from?: number,
  ): {
    pages: number;
    from: number;
    aspect: number;
    calRel: number;
    Hp: number;
    Wp: number;
    ov: number;
    bt: number;
    jb: number;
    tp: number;
    leaves: number;
    Hc: number;
    Wc: number;
    T: number;
    rd: number;
    arc: number;
    center: import("three").Vector3;
    closedW: number;
    dive?: number;
  };
