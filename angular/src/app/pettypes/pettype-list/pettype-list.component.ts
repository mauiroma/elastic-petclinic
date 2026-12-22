import {ChangeDetectorRef, Component, OnInit} from '@angular/core';
import {PetType} from '../pettype';
import {Router} from '@angular/router';
import {PetTypeService} from '../pettype.service';
import {Specialty} from '../../specialties/specialty';
import { finalize } from 'rxjs/operators';

@Component({
  selector: 'app-pettype-list',
  standalone: false,
  templateUrl: './pettype-list.component.html',
  styleUrls: ['./pettype-list.component.css']
})
export class PettypeListComponent implements OnInit {
  pettypes: PetType[];
  errorMessage: string;
  responseStatus: number;
  isPetTypesDataReceived: boolean = false;
  isInsert = false;

  constructor(private pettypeService: PetTypeService, private router: Router, private cdr: ChangeDetectorRef) {
    this.pettypes = [] as PetType[];
  }

  ngOnInit() {
    this.pettypeService.getPetTypes().pipe(
      finalize(() => {
        this.isPetTypesDataReceived = true;
        this.cdr.detectChanges();
      })
    ).subscribe(
      pettypes => { this.pettypes = pettypes; this.cdr.detectChanges(); },
      error => { this.errorMessage = error as any; this.cdr.detectChanges(); }
      );
  }

  deletePettype(pettype: PetType) {
    this.pettypeService.deletePetType(pettype.id.toString()).subscribe(
      response => {
        this.responseStatus = response;
        this.pettypes = this.pettypes.filter(currentItem => !(currentItem.id === pettype.id));
        this.cdr.detectChanges();
      },
      error => { this.errorMessage = error as any; this.cdr.detectChanges(); });
  }

  onNewPettype(newPetType: Specialty) {
    this.pettypes.push(newPetType);
    this.showAddPettypeComponent();
  }

  showAddPettypeComponent() {
    this.isInsert = !this.isInsert;
  }

  showEditPettypeComponent(updatedPetType: PetType) {
    this.router.navigate(['/pettypes', updatedPetType.id.toString(), 'edit']);
  }

  gotoHome() {
    this.router.navigate(['/welcome']);
  }
}
